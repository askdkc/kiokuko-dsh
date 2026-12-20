/** Generated from official rosters and exact-route models.dev metadata. */
export const OPEN_CODE_SNAPSHOTS = {
  "opencode": {
    "version": 1,
    "provider": "opencode",
    "fetchedAt": 1797721028967,
    "roster": [
      "amazon-ergo-1.0",
      "bge-m3",
      "big-pickle",
      "claude-fable-5",
      "claude-fable-5-1",
      "claude-fable-5-2",
      "claude-haiku-4-5",
      "claude-haiku-5-5",
      "claude-opus-4-5",
      "claude-opus-4-6",
      "claude-opus-4-7",
      "claude-opus-4-8",
      "claude-opus-5",
      "claude-opus-5-5",
      "claude-sonnet-4-6",
      "claude-sonnet-5",
      "claude-sonnet-5-5",
      "codestral-embed",
      "cohere-embed-v5-fast",
      "cohere-embed-v5-pro",
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-fast",
      "deepseek-v4.1-flash-free",
      "deepseek-v4.1-flash-ultra-fast",
      "flint-v1.1-free",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.6-flash",
      "gemini-3.7-flash",
      "gemini-3.8-flash",
      "gemini-3.8-flash-lite-tts",
      "gemini-3.8-flash-tts",
      "gemini-4-argon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-decision-1",
      "gemini-decision-2",
      "gemini-embedding-001",
      "gemini-embedding-2",
      "gemini-helium",
      "gemini-nano-banana-2.1",
      "gemini-nano-banana-3",
      "gemini-omni-1.2-flash",
      "gemini-transcribe-1",
      "glm-5.3",
      "glm-5.3-fast",
      "glm-5.3-flash",
      "gpt-5",
      "gpt-5-codex",
      "gpt-5.1",
      "gpt-5.1-codex",
      "gpt-5.1-codex-max",
      "gpt-5.1-codex-mini",
      "gpt-5.2",
      "gpt-5.2-codex",
      "gpt-5.3-codex",
      "gpt-5.3-codex-spark",
      "gpt-5.4",
      "gpt-5.4-mini",
      "gpt-5.4-nano",
      "gpt-5.4-pro",
      "gpt-5.5",
      "gpt-5.5-pro",
      "gpt-5.6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-luna",
      "gpt-6-luna-decision",
      "gpt-6-sol",
      "gpt-6.1-sol",
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.3-astra",
      "gpt-image-2.5-sunburst",
      "gpt-live-1",
      "gpt-live-1.1",
      "gpt-transcribe",
      "grok-4.5",
      "grok-4.6",
      "grok-4.7",
      "grok-build-0.1",
      "grok-imagine-image-2.0",
      "grok-imagine-video-1.5",
      "grok-imagine-video-1.5-lite",
      "grok-voice-transcribe-2.0",
      "grok-voice-tts-1.0",
      "hy4-flash-free",
      "iceman-free",
      "jev-1.13",
      "jev-1.13-free",
      "jev-1.14",
      "jev-1.16",
      "kimi-k3",
      "kimi-k3.1-pro",
      "kimi-k3.1-pro-fast",
      "kokoro-82m",
      "mimo-v2.6-flash-free",
      "minimax-m2.5",
      "minimax-m2.7",
      "minimax-m3",
      "mistral-embed",
      "mistral-large-4",
      "muse-ember-1.0",
      "muse-ember-1.1",
      "muse-ember-1.1-free",
      "muse-image-2.0",
      "muse-spark-1.2",
      "muse-spark-1.3",
      "muse-video-2.0",
      "muse-wonder-1.0",
      "nemotron-3.5-lightning-free",
      "nemotron-3.5-super-vl-free",
      "qwen3-embedding-8b",
      "qwen3.5-plus",
      "qwen3.6-plus",
      "qwen3.8-flash",
      "qwen3.8-max",
      "qwen3.8-omni-flash",
      "seedance-2.5",
      "seedance-2.5-flash",
      "seedream-5.5",
      "sonic-3",
      "subq-savant-1.4-free",
      "text-embedding-3-large",
      "text-embedding-3-small",
      "veo-3.1",
      "veo-3.1-fast",
      "voxtral-mini-transcribe-3",
      "voxtral-small-transcribe-3",
      "voxtral-tts-3",
      "voyage-4",
      "voyage-code-4",
      "whisper-large-v3",
      "whisper-large-v3-turbo"
    ],
    "models": [
      {
        "id": "amazon-ergo-1.0",
        "name": "Amazon Ergo 1.0",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 1.1,
          "output": 3.3,
          "cache_read": 0.033,
          "cache_write": 1.375
        }
      },
      {
        "id": "big-pickle",
        "name": "Big Pickle",
        "protocol": "chat",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        }
      },
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        }
      },
      {
        "id": "claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        }
      },
      {
        "id": "claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        }
      },
      {
        "id": "claude-haiku-4-5",
        "name": "Claude Haiku 4.5",
        "protocol": "messages",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        }
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        }
      },
      {
        "id": "claude-opus-4-5",
        "name": "Claude Opus 4.5",
        "protocol": "messages",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        }
      },
      {
        "id": "claude-opus-4-6",
        "name": "Claude Opus 4.6",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "max"
        ],
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        }
      },
      {
        "id": "claude-opus-4-7",
        "name": "Claude Opus 4.7",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        }
      },
      {
        "id": "claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        }
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        }
      },
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        }
      },
      {
        "id": "claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "max"
        ],
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        }
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        }
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        }
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "high",
          "max"
        ],
        "cost": {
          "input": 1.74,
          "output": 3.48,
          "cache_read": 0.145
        }
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash 1214",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.12,
          "output": 0.48,
          "cache_read": 0.0024
        }
      },
      {
        "id": "deepseek-v4.1-flash-fast",
        "name": "DeepSeek V4.1 Flash 1214 Fast",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        }
      },
      {
        "id": "deepseek-v4.1-flash-free",
        "name": "DeepSeek V4.1 Flash 1214 Free",
        "protocol": "chat",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "deepseek-v4.1-flash-ultra-fast",
        "name": "DeepSeek V4.1 Flash 1214 Ultra Fast",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 1.2,
          "output": 4.8,
          "cache_read": 0.024
        }
      },
      {
        "id": "flint-v1.1-free",
        "name": "Flint 1.1 Free",
        "protocol": "chat",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "gemini-3.5-flash",
        "name": "Gemini 3.5 Flash",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15,
          "input_audio": 1.5
        }
      },
      {
        "id": "gemini-3.5-flash-lite",
        "name": "Gemini 3.5 Flash Lite",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        }
      },
      {
        "id": "gemini-3.6-flash",
        "name": "Gemini 3.6 Flash",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        }
      },
      {
        "id": "gemini-3.7-flash",
        "name": "Gemini 3.7 Flash",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        }
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        }
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        }
      },
      {
        "id": "gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        }
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        }
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15,
          "input_audio": 3
        }
      },
      {
        "id": "gemini-helium",
        "name": "Gemini Helium",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        }
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.56,
          "output": 1.76,
          "cache_read": 0.104
        }
      },
      {
        "id": "glm-5.3-fast",
        "name": "GLM-5.3 Fast",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.52
        }
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        }
      },
      {
        "id": "gpt-5",
        "name": "GPT-5",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        }
      },
      {
        "id": "gpt-5-codex",
        "name": "GPT-5 Codex",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        }
      },
      {
        "id": "gpt-5.1",
        "name": "GPT-5.1",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        }
      },
      {
        "id": "gpt-5.1-codex",
        "name": "GPT-5.1 Codex",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        }
      },
      {
        "id": "gpt-5.1-codex-max",
        "name": "GPT-5.1 Codex Max",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        }
      },
      {
        "id": "gpt-5.1-codex-mini",
        "name": "GPT-5.1 Codex Mini",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.025
        }
      },
      {
        "id": "gpt-5.2",
        "name": "GPT-5.2",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        }
      },
      {
        "id": "gpt-5.2-codex",
        "name": "GPT-5.2 Codex",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        }
      },
      {
        "id": "gpt-5.3-codex",
        "name": "GPT-5.3 Codex",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        }
      },
      {
        "id": "gpt-5.3-codex-spark",
        "name": "GPT-5.3 Codex Spark",
        "protocol": "responses",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        }
      },
      {
        "id": "gpt-5.4",
        "name": "GPT-5.4",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25
        }
      },
      {
        "id": "gpt-5.4-mini",
        "name": "GPT-5.4 Mini",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        }
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 Nano",
        "protocol": "responses",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        }
      },
      {
        "id": "gpt-5.4-pro",
        "name": "GPT-5.4 Pro",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 30,
          "output": 180,
          "cache_read": 30
        }
      },
      {
        "id": "gpt-5.5",
        "name": "GPT-5.5",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        }
      },
      {
        "id": "gpt-5.5-pro",
        "name": "GPT-5.5 Pro",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 30,
          "output": 180,
          "cache_read": 30
        }
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        }
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5
        }
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5
        }
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        }
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        }
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        }
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        }
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        }
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        }
      },
      {
        "id": "gpt-6.3-astra",
        "name": "GPT-6.3 Astra",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "input_audio": 8
        }
      },
      {
        "id": "grok-4.5",
        "name": "Grok 4.5",
        "protocol": "responses",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3
        }
      },
      {
        "id": "grok-4.6",
        "name": "Grok 4.6",
        "protocol": "responses",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        }
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "protocol": "responses",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        }
      },
      {
        "id": "grok-build-0.1",
        "name": "Grok Build 0.1",
        "protocol": "responses",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 1,
          "output": 2,
          "cache_read": 0.2
        }
      },
      {
        "id": "hy4-flash-free",
        "name": "Hy4 flash Free",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "high"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3
        }
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2
        }
      },
      {
        "id": "kimi-k3.1-pro-fast",
        "name": "Kimi K3.1 Pro Fast",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 4
        }
      },
      {
        "id": "mimo-v2.6-flash-free",
        "name": "MiMo-V2.6-Flash Free",
        "protocol": "chat",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "minimax-m2.5",
        "name": "MiniMax-M2.5",
        "protocol": "chat",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        }
      },
      {
        "id": "minimax-m2.7",
        "name": "MiniMax-M2.7",
        "protocol": "chat",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        }
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax-M3",
        "protocol": "chat",
        "contextWindow": 512000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        }
      },
      {
        "id": "muse-ember-1.0",
        "name": "Muse Ember 1.0",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 270000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.004,
          "cache_write": 0
        }
      },
      {
        "id": "muse-ember-1.1",
        "name": "Muse Ember 1.1",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 270000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        }
      },
      {
        "id": "muse-ember-1.1-free",
        "name": "Muse Ember 1.1 Free",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 270000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "muse-spark-1.2",
        "name": "Muse Spark 1.2",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        }
      },
      {
        "id": "muse-spark-1.3",
        "name": "Muse Spark 1.3",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        }
      },
      {
        "id": "muse-wonder-1.0",
        "name": "Muse Wonder",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        }
      },
      {
        "id": "nemotron-3.5-lightning-free",
        "name": "Nemotron 3.5 Lightning Free",
        "protocol": "chat",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "nemotron-3.5-super-vl-free",
        "name": "Nemotron 3.5 Super VL Free",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "qwen3.5-plus",
        "name": "Qwen3.5 Plus",
        "protocol": "messages",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        }
      },
      {
        "id": "qwen3.6-plus",
        "name": "Qwen3.6 Plus",
        "protocol": "messages",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "cache_write": 0.625
        }
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        }
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "protocol": "chat",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        }
      },
      {
        "id": "qwen3.8-omni-flash",
        "name": "Qwen3.8 Omni Flash",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "xhigh"
        ],
        "cost": {
          "input": 0.113,
          "output": 0.382,
          "cache_read": 0.014,
          "cache_write": 0.113
        }
      },
      {
        "id": "subq-savant-1.4-free",
        "name": "SubQ Savant 1.4 Free",
        "protocol": "responses",
        "contextWindow": 4194304,
        "maxTokens": 4194304,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      }
    ],
    "excluded": [
      {
        "id": "bge-m3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "codestral-embed",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "cohere-embed-v5-fast",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "cohere-embed-v5-pro",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-3.8-flash-lite-tts",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-3.8-flash-tts",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-decision-1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-decision-2",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-embedding-001",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-embedding-2",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-nano-banana-2.1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-nano-banana-3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-omni-1.2-flash",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-transcribe-1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-6-luna-decision",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-image-2.5-sunburst",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-live-1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-live-1.1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-transcribe",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "grok-imagine-image-2.0",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "grok-imagine-video-1.5",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "grok-imagine-video-1.5-lite",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "grok-voice-transcribe-2.0",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "grok-voice-tts-1.0",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "iceman-free",
        "reason": "model capabilities unavailable"
      },
      {
        "id": "jev-1.13",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "jev-1.13-free",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "jev-1.14",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "jev-1.16",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "kokoro-82m",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "mistral-embed",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "mistral-large-4",
        "reason": "unsupported or unknown wire protocol"
      },
      {
        "id": "muse-image-2.0",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "muse-video-2.0",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "qwen3-embedding-8b",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "seedance-2.5",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "seedance-2.5-flash",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "seedream-5.5",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "sonic-3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "text-embedding-3-large",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "text-embedding-3-small",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "veo-3.1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "veo-3.1-fast",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "voxtral-mini-transcribe-3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "voxtral-small-transcribe-3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "voxtral-tts-3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "voyage-4",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "voyage-code-4",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "whisper-large-v3",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "whisper-large-v3-turbo",
        "reason": "metadata unavailable for this route and id"
      }
    ]
  },
  "opencode-go": {
    "version": 1,
    "provider": "opencode-go",
    "fetchedAt": 1797721028968,
    "roster": [
      "beam-contributor",
      "claude-haiku-5-5",
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-fast",
      "gemini-4-argon",
      "gemini-decision-1",
      "gemini-decision-2",
      "gemini-embedding-2",
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.4",
      "gpt-5.6-luna",
      "gpt-6-luna",
      "gpt-6-luna-decision",
      "grok-4.7",
      "hy4",
      "hy4-flash",
      "iceman-contributor-free",
      "jev-1.14",
      "jev-1.16",
      "kimi-k3",
      "kimi-k3.1-pro",
      "longcat-2.5",
      "mimo-v2.6-flash",
      "mimo-v2.6-pro",
      "minimax-m3",
      "minimax-m3.1-flash",
      "minimax-m4",
      "muse-ember-1.1",
      "qwen3-embedding-8b",
      "qwen3.7-plus",
      "qwen3.8-flash",
      "qwen3.8-max",
      "qwen4-max",
      "step-5",
      "subq-savant-1.4-free",
      "text-embedding-3-small"
    ],
    "models": [
      {
        "id": "beam-contributor",
        "name": "Beam Contributor",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        }
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "high",
          "max"
        ],
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        }
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash 1214",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        }
      },
      {
        "id": "deepseek-v4.1-flash-fast",
        "name": "DeepSeek V4.1 Flash 1214 Fast",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        }
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "protocol": "google",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high"
        ],
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        }
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        }
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        }
      },
      {
        "id": "glm-5.4",
        "name": "GLM-5.4",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        }
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        }
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "protocol": "responses",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        }
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "protocol": "responses",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        }
      },
      {
        "id": "hy4",
        "name": "Hy4",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "high"
        ],
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        }
      },
      {
        "id": "hy4-flash",
        "name": "Hy4 flash",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "none",
          "high"
        ],
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        }
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "max"
        ],
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3
        }
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2
        }
      },
      {
        "id": "longcat-2.5",
        "name": "LongCat-2.5",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006,
          "cache_write": 0
        }
      },
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        }
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "protocol": "chat",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.003625
        }
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax-M3",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        }
      },
      {
        "id": "minimax-m3.1-flash",
        "name": "MiniMax M3.1 Flash",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        }
      },
      {
        "id": "minimax-m4",
        "name": "MiniMax M4",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        }
      },
      {
        "id": "muse-ember-1.1",
        "name": "Muse Ember 1.1",
        "protocol": "responses",
        "contextWindow": 1048576,
        "maxTokens": 270000,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        }
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [],
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.04,
          "cache_write": 0.5
        }
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        }
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        }
      },
      {
        "id": "qwen4-max",
        "name": "Qwen4 Max",
        "protocol": "messages",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "high",
          "xhigh"
        ],
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075,
          "cache_write": 1.875
        }
      },
      {
        "id": "step-5",
        "name": "Step 5",
        "protocol": "chat",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": true,
        "efforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        }
      },
      {
        "id": "subq-savant-1.4-free",
        "name": "SubQ Savant 1.4 Free",
        "protocol": "responses",
        "contextWindow": 4194304,
        "maxTokens": 4194304,
        "inputModalities": [
          "text",
          "image"
        ],
        "toolCall": true,
        "reasoning": true,
        "temperature": false,
        "efforts": [
          "low",
          "high",
          "max"
        ],
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        }
      }
    ],
    "excluded": [
      {
        "id": "gemini-decision-1",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-decision-2",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gemini-embedding-2",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "gpt-6-luna-decision",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "iceman-contributor-free",
        "reason": "model capabilities unavailable"
      },
      {
        "id": "jev-1.14",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "jev-1.16",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "qwen3-embedding-8b",
        "reason": "metadata unavailable for this route and id"
      },
      {
        "id": "text-embedding-3-small",
        "reason": "metadata unavailable for this route and id"
      }
    ]
  }
};
