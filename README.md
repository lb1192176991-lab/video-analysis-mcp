# Video Analysis MCP Server

A Model Context Protocol (MCP) server for video analysis, powered by local GPU acceleration.

## Features

- **🎬 Metadata** — Extract video/audio metadata: codec, resolution, duration, bitrate, FPS
- **📸 Scene Detection** — Detect scene changes and extract key frames
- **🎤 Transcription** — Speech-to-text via Whisper (GPU accelerated)
- **🔍 Frame Description** — Optional VLM-based frame content understanding

## Requirements

- **Node.js 18+**
- **ffmpeg** (for video processing)
- **Python 3.10+** with torch, transformers, openai-whisper (for transcription & frame analysis)
- **NVIDIA GPU** recommended for GPU acceleration (CUDA 11.8+)

### Quick install for local GPU pipeline

```bash
pip install torch torchaudio transformers openai-whisper yt-dlp
```

## Installation

### Via npx (no install)

```bash
npx @lb1192176991/video-analysis-mcp
```

### Via npm

```bash
npm install -g @lb1192176991/video-analysis-mcp
video-analysis-mcp
```

### Claude Desktop / Cline / Continue

Add to your MCP config:

```json
{
  "mcpServers": {
    "video-analysis": {
      "command": "npx",
      "args": ["-y", "@lb1192176991/video-analysis-mcp"]
    }
  }
}
```

### Hermes Agent

Add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  video-analysis:
    command: "npx"
    args: ["-y", "@lb1192176991/video-analysis-mcp"]
```

## Tools

### `video_metadata`

Get detailed metadata from a video file or URL.

**Parameters:**
- `source` (required): Local file path or URL

**Returns:** JSON with streams (video, audio) and format info.

### `analyze_video`

Extract key frames via scene detection + optional VLM description.

**Parameters:**
- `source` (required): Local file path or URL
- `max_frames` (optional, default: 5): Max key frames to extract

**Returns:** Metadata + scene detection output + extracted frames list.

### `transcribe_video`

Transcribe audio from a video using Whisper.

**Parameters:**
- `source` (required): Local file path or URL
- `language` (optional): Language code (auto-detect if omitted)

**Returns:** JSON with full transcription text + timestamped segments.

## License

MIT
