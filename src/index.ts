#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { execSync } from "child_process";
import { existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORK_DIR = join(__dirname, "..", "work");
if (!existsSync(WORK_DIR)) mkdirSync(WORK_DIR, { recursive: true });

const server = new Server(
  { name: "video-analysis-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// ---------- helpers ----------

function run(cmd: string, cwd = WORK_DIR): string {
  try {
    return execSync(cmd, { cwd, encoding: "utf-8", maxBuffer: 50 * 1024 * 1024 });
  } catch (e: any) {
    return `ERROR: ${e.stderr?.trim() || e.message}`;
  }
}

function getFfmpegPath(): string {
  try {
    return execSync("which ffmpeg", { encoding: "utf-8" }).trim();
  } catch {
    return "ffmpeg";
  }
}

function safeName(urlOrPath: string): string {
  // Keep only alphanumeric, dash, underscore
  return urlOrPath.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
}

// ---------- tools ----------

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "analyze_video",
      description:
        "Analyze a video file or URL: extract key frames (scene detection), metadata, duration, resolution, codec info.",
      inputSchema: {
        type: "object",
        properties: {
          source: {
            type: "string",
            description: "Local file path or URL (http/https) to the video",
          },
          max_frames: {
            type: "number",
            description: "Max key frames to extract (default: 5)",
            default: 5,
          },
        },
        required: ["source"],
      },
    },
    {
      name: "transcribe_video",
      description:
        "Transcribe audio from a video file or URL using Whisper (GPU accelerated). Returns text with timestamps.",
      inputSchema: {
        type: "object",
        properties: {
          source: {
            type: "string",
            description: "Local file path or URL (http/https) to the video",
          },
          language: {
            type: "string",
            description: "Language code (e.g. 'en', 'zh', 'ja'). Auto-detect if omitted.",
          },
        },
        required: ["source"],
      },
    },
    {
      name: "video_metadata",
      description:
        "Get detailed metadata from a video file or URL: duration, resolution, codec, bitrate, fps, audio info.",
      inputSchema: {
        type: "object",
        properties: {
          source: {
            type: "string",
            description: "Local file path or URL (http/https) to the video",
          },
        },
        required: ["source"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === "video_metadata") {
    const source = String(args?.source || "");
    const inputPath = await resolveSource(source);
    const ffprobe = getFfmpegPath().replace("ffmpeg", "ffprobe");
    const cmd = `${ffprobe} -v quiet -print_format json -show_format -show_streams "${inputPath}"`;
    const result = run(cmd);
    await cleanupTemp(inputPath, source);
    return { content: [{ type: "text", text: result }] };
  }

  if (name === "analyze_video") {
    const source = String(args?.source || "");
    const maxFrames = Number(args?.max_frames) || 5;
    const inputPath = await resolveSource(source);
    const id = safeName(source);
    const framesDir = join(WORK_DIR, `frames_${id}`);

    if (!existsSync(framesDir)) mkdirSync(framesDir, { recursive: true });

    // Get metadata
    const ffprobe = getFfmpegPath().replace("ffmpeg", "ffprobe");
    const metaCmd = `${ffprobe} -v quiet -print_format json -show_format -show_streams "${inputPath}"`;
    const metadata = run(metaCmd);

    // Scene detection + key frame extraction
    const sceneCmd = `${getFfmpegPath()} -i "${inputPath}" -filter:v "select='gt(scene,0.3)',showinfo" -vsync vfr -q:v 2 -vframes ${maxFrames} "${framesDir}/frame_%03d.jpg" 2>&1`;
    const sceneResult = run(sceneCmd);

    // List extracted frames
    const listResult = run(`ls -la "${framesDir}" 2>/dev/null | grep -v "^total"`);

    // Try to describe frames with Python + transformers VLM
    const frameFiles: string[] = run(`ls "${framesDir}"/*.jpg 2>/dev/null | head -${maxFrames}`).trim().split("\n").filter(Boolean);

    let descriptions = "Frame descriptions: VLM not available or failed";
    if (frameFiles.length > 0 && frameFiles[0]) {
      const framesJson = JSON.stringify(frameFiles);
      const pyScript = `
import sys, json
try:
    from transformers import pipeline
    from PIL import Image
    frames = ${framesJson}
    descriptions = []
    try:
        vlm = pipeline("image-to-text", model="llava-hf/llava-1.5-7b-hf", device=0)
        for f in frames:
            result = vlm(f, generate_kwargs={"max_new_tokens": 80})
            desc = result[0]["generated_text"] if result else "no description"
            descriptions.append({"frame": f.split("/")[-1], "description": desc})
    except Exception as e:
        descriptions.append({"error": str(e)})
    print(json.dumps(descriptions))
except Exception as e:
    print(json.dumps({"error": str(e)}))
`;
      const pyResult = run(`python3 -c ${JSON.stringify(pyScript)}`);
      descriptions = pyResult;
    }

    // Cleanup frames
    run(`rm -rf "${framesDir}"`);
    await cleanupTemp(inputPath, source);

    return {
      content: [
        {
          type: "text",
          text: `=== METADATA ===\n${metadata}\n\n=== SCENE DETECTION ===\n${sceneResult}\n\n=== FRAMES ===\n${listResult}\n\n=== DESCRIPTIONS ===\n${descriptions}`,
        },
      ],
    };
  }

  if (name === "transcribe_video") {
    const source = String(args?.source || "");
    const lang = String(args?.language || "");
    const inputPath = await resolveSource(source);
    const id = safeName(source);
    const audioPath = join(WORK_DIR, `${id}_audio.wav`);

    // Extract audio
    const extractCmd = `${getFfmpegPath()} -i "${inputPath}" -vn -acodec pcm_s16le -ar 16000 -ac 1 "${audioPath}" 2>&1`;
    const extractResult = run(extractCmd);
    if (extractResult.startsWith("ERROR")) {
      await cleanupTemp(inputPath, source);
      run(`rm -f "${audioPath}"`);
      return { content: [{ type: "text", text: `Audio extraction failed: ${extractResult}` }] };
    }

    // Transcribe with Whisper
    const langArg = lang ? `, "language": "${lang}"` : "";
    const whisperScript = `
import whisper, json
model = whisper.load_model("medium")
result = model.transcribe("${audioPath}"${langArg ? `, language="${lang}"` : ""})
print(json.dumps({"text": result["text"], "segments": result["segments"]}, ensure_ascii=False))
`;
    const whisperResult = run(`python3 -c ${JSON.stringify(whisperScript)}`);

    // Cleanup
    run(`rm -f "${audioPath}"`);
    await cleanupTemp(inputPath, source);

    return {
      content: [{ type: "text", text: whisperResult }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

// ---------- source resolution ----------

async function resolveSource(source: string): Promise<string> {
  if (source.startsWith("http://") || source.startsWith("https://")) {
    const id = safeName(source);
    const ext = source.match(/\.(\w+)(\?|$)/)?.[1] || "mp4";
    const dest = join(WORK_DIR, `download_${id}.${ext}`);
    const result = run(`yt-dlp -o "${dest}" --merge-output-format mp4 "${source}" 2>&1 | tail -3`);
    if (result.startsWith("ERROR")) {
      run(`curl -L -o "${dest}" "${source}" 2>&1`);
    }
    return dest;
  }
  return source;
}

async function cleanupTemp(path: string, originalSource: string) {
  if (originalSource.startsWith("http")) {
    run(`rm -f "${path}"`);
  }
}

// ---------- start ----------

const transport = new StdioServerTransport();
await server.connect(transport);
