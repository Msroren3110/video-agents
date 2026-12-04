# 🎬 My Studio — script → storyboard → render

A private app that runs on your computer: you write a script with GPT, get a storyboard with an animation prompt for each frame,
choose the render engine and resolution, and only after your approval does it send the job to your Higgsfield account.

## Workflow (with approval at each stage)
1. **Script** – chat with GPT, edit the script yourself, then **approve**.
2. **Storyboard + animation** – GPT breaks the script into frames (image prompt, motion prompt, camera, duration).
   You create an image per frame **through GPT** (Higgsfield is used only for the video rendering), regenerate if you don't like it, and **approve each frame**.
3. **Render** – for each frame choose an engine (DoP / Kling / Seedance...), resolution and duration → the confirmation screen shows a summary →
   only after you tick "I approve" are the jobs sent to Higgsfield. Status refreshes automatically, and the finished video appears in the frame.

The server rejects a render without explicit approval or for an unapproved frame (protection for your credits).

## Install
Requires Node.js 20.12 or later. No external dependencies.
```bash
cd studio
cp .env.example .env     # fill in your keys
npm start                # http://localhost:3000
```

## Keys
- **OpenAI** – an API key from platform.openai.com (a ChatGPT Plus subscription does not include the API; you need a separate API account with credit).
- **Higgsfield** – an API key and secret from your Higgsfield account (cloud.higgsfield.ai).
- **PUBLIC_BASE_URL** – Higgsfield needs to fetch the frame image from a URL. Because the images are created in GPT and stored on your computer,
  set up a tunnel (`ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`) and put its address here.

## Engines and resolutions
The image settings (GPT) and the video engines, resolutions and durations are defined in `engines.json`; add or change models as they appear in your Higgsfield account.
The connection to Higgsfield is in `lib/higgsfield.js` (one file, in case the API changes).
