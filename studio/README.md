# 🎬 My Studio — script → storyboard → render

A private app that runs on your computer: you write a script with GPT, get a storyboard with an animation prompt for each frame,
choose the render engine and resolution, and only after your approval does it send the job to your Higgsfield account.

## Workflow (with approval at each stage)
1. **Script** – chat with GPT, edit the script yourself, then **approve**.
2. **Storyboard + animation** – GPT breaks the script into frames (image prompt, motion prompt, camera, duration).
   You create an image per frame **through GPT** (Higgsfield is used only for the video rendering), regenerate if you don't like it, and **approve each frame**.
3. **Render** – for each frame choose an engine (DoP / Kling / Seedance...), resolution and duration → the confirmation screen shows a summary →
   only after you tick "I approve" are the jobs sent to Higgsfield. Status refreshes automatically, and the finished video appears in the frame.

4. **Final video** – join all the clips into one video: choose the order, the take for each frame,
   the aspect ratio, the resolution (720p/1080p) and the transition (straight cut or a soft crossfade). Joining runs on your computer with ffmpeg
   and costs no credits. Clips without sound get silence so the video stays in sync. The last 10 versions are kept.

The server rejects a render without explicit approval or for an unapproved frame (protection for your credits).

## Install
Requires Node.js 20.12 or later and **ffmpeg** (for joining the clips). No other dependencies.
- Mac: `brew install ffmpeg` · Windows: `winget install ffmpeg` · Linux: `sudo apt install ffmpeg`
- If ffmpeg is not on your PATH, set `FFMPEG_PATH` and `FFPROBE_PATH` in `.env`.
```bash
cd studio
cp .env.example .env     # fill in your keys
npm start                # http://localhost:3000
```

## Keys
- **OpenAI** – an API key from platform.openai.com (a ChatGPT Plus subscription does not include the API; you need a separate API account with credit).
- **Higgsfield** – an API key and secret from your Higgsfield account (cloud.higgsfield.ai).
- The frame images are uploaded to Higgsfield automatically when you send them to render (no ngrok or public address needed).

## Engines and resolutions
The image settings (GPT) and the video engines, resolutions and durations are defined in `engines.json`; add or change models as they appear in your Higgsfield account.
The connection to Higgsfield is in `lib/higgsfield.js` (one file, in case the API changes).
