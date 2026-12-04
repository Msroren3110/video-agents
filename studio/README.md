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

## ✨ Music and subtitles (optional)
After the final video is ready, the "✨ Music and subtitles" panel appears. Each option is a separate choice, and you get a **new version** without touching the original:
- **🎵 Background music** – upload a file, then set the music volume, the volume of the video's own sound, which second to start from, fade in/out,
  and automatic lowering of the music while there is talking or singing. Music shorter than the video loops.
- **💬 Hebrew subtitles** – fill them automatically from the **song lyrics**, from the **storyboard text**, or by **automatic transcription** of the video,
  then edit the text and timing. Choose position, size, style (white with outline / yellow / dark background) and font.
  Burn them into the video, or create only an **SRT** file to upload to Instagram/YouTube. The text is shown right-to-left correctly,
  including punctuation, numbers and English words.
- Runs on your computer (ffmpeg) and costs no credits.

## 🎤 Music video with lip-sync ("+ 🎤 Song clip" button)
1. **Song and character** – upload the song, choose all of it or a section (start/end from the player, or type them in) →
   the lyrics are transcribed automatically with timestamps (GPT Whisper), and you can fix them. Upload an image of your character and describe it –
   it is used as the reference in every frame, so the character looks the same throughout the clip.
2. **Script** – GPT already knows the song, the lyrics and the timing ("🪄 Write me a script from the song" button).
3. **Storyboard** – "🪄 Build everything automatically": breaks the section into frames that add up exactly to its length (whole seconds), marks each frame
   as **🎤 singing** (lip-sync) or a background shot, and generates all the images. You review and approve.
4. **Render** – for each singing frame, the app cuts exactly that frame's piece of the song, uploads it to Higgsfield together with the image,
   and sends both to the lip-sync engine (Wan 2.7 / Seedance 2.0). Regular frames go to the regular engines. The approval screen works as before.
5. **Final video** – when all the clips are ready it joins them **automatically** with the original song as the soundtrack. Each clip is trimmed
   to exactly its time slot, so the lip-sync stays in sync.

> ⚠️ The lip-sync model names on the Higgsfield API (`path` and `body` under `lipsync` in `engines.json`) are not verified –
> check them in your Higgsfield account and adjust if needed. Each lip-sync clip is limited to the engine's lengths (for example 2–15 seconds).

## Install and run on your computer
**One-time setup:**
1. Install **Node.js** (LTS version) from nodejs.org.
2. Install **ffmpeg**: Mac – `brew install ffmpeg` · Windows – `winget install ffmpeg`.
3. Download the code to your computer (ZIP from GitHub, or `git clone`).

**Starting:** double-click `start-mac.command` (Mac) or `start-windows.bat` (Windows) in the `studio` folder.
The browser opens by itself at http://localhost:3000. Keep the black window open while you work; closing it stops the app.

Or from the terminal: `cd studio && node server.js`

- If ffmpeg is not on your PATH, set `FFMPEG_PATH` and `FFPROBE_PATH` in `.env`.
- All your projects, images and videos are saved in `studio/data`. Back up that folder if you want to keep everything.

## Connecting your accounts (once)
Open **⚙️ Connections** at the top of the app (it also opens automatically on first launch). For each service there are step-by-step instructions
and a button that opens the right page. You sign in there with your Google account, create a key and paste it into the app:
- **OpenAI** – an API key from platform.openai.com (a separate pay-as-you-go account from the ChatGPT subscription, same Google login).
- **Higgsfield** – an API key and secret from cloud.higgsfield.ai.
- "Save and test" checks the connection right away (without spending credits) and explains what's wrong if it fails.
- The keys are stored only on your computer (`data/settings.json`) and are never shown in full in the app.
- You can also set a password for the app there. A `.env` file still works as an alternative.

## Engines and resolutions
The image settings (GPT) and the video engines, resolutions and durations are defined in `engines.json`; add or change models as they appear in your Higgsfield account.
The connection to Higgsfield is in `lib/higgsfield.js` (one file, in case the API changes).
