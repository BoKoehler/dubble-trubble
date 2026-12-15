# Dubble Trouble 🎬🎙️

A party game you run entirely from your phone. Pick a movie or TV scene, watch it once with the real sound, grab a character, and record new voices over the muted clip. Then everyone watches the premiere together.

- **No PC needed.** The host starts the party on a phone. Everyone else joins with a 4-letter code.
- **Free.** No app store and no accounts. It runs in the phone's browser.
- **Same room or remote.** One main screen (the host's phone, or any TV/laptop browser) or every phone plays the video.
- **Two recording styles.** Take turns (you hear earlier takes while you record) or all at once.

---

## How a round works

1. **Pick a scene.** The host searches YouTube in the game, picks from the scene ideas, or pastes a link. Then they trim it to 15–90 seconds and name the characters.
2. **Watch it.** Everyone watches the clip once with the original sound so they know how it goes.
3. **Cast it.** Players tap the character(s) they want to voice. The host can shuffle roles.
4. **Record.** The scene plays muted on your phone while you do your character's lines. Listen back, redo, or keep it.
5. **Premiere.** All the takes play together over the video. Throw emoji reactions, then on to the next scene.

---

## Put it online (free, about 10 minutes)

The game is a small Node.js server. The easiest free host is **[Render](https://render.com)**.

### 1. Get the code onto GitHub
Create a GitHub account if you don't have one, and put this folder in a repository.

### 2. Deploy on Render
1. Sign up at [render.com](https://render.com) with your GitHub account.
2. Click **New → Blueprint** and pick your repository. Render reads `render.yaml` and sets everything up.
   - Or use **New → Web Service** and set: Build command `npm ci --omit=dev`, Start command `npm start`, Instance type **Free**.
3. When it asks for `YOUTUBE_API_KEY`, leave it empty for now (step 3 below) or paste your key.
4. Wait for the deploy to finish. You get a link like `https://dubble-trouble-abcd.onrender.com`. That's your game!

> **Heads-up about the free plan:** Render puts free apps to sleep after 15 minutes with no visitors. The first time you open it on game night it takes about a minute to wake up, and after that it's fast. The game pings the server during play so it won't fall asleep mid-party. If the wait bugs you, Render's Starter plan ($7/month) keeps it always on.

### 3. Turn on in-game YouTube search (free, recommended)
Without this you can still paste YouTube links. With it you can search and tap clips right in the game.

1. Go to [console.cloud.google.com](https://console.cloud.google.com/) and create a project (any name).
2. Open **APIs & Services → Library**, search **YouTube Data API v3**, and click **Enable**.
3. Open **APIs & Services → Credentials → Create credentials → API key**. Copy the key.
4. Recommended: click the key → **API restrictions → Restrict key → YouTube Data API v3** → Save.
5. In Render, open your service → **Environment** → add `YOUTUBE_API_KEY` = your key → Save. It redeploys by itself.

The free quota covers about **95 searches a day**, and repeat searches are cached for 12 hours. No credit card needed.

---

## Tips for game night

- **Add it to your home screen.** iPhone: Safari → Share → *Add to Home Screen*. Android: Chrome → ⋮ → *Add to Home screen*. Then it opens full-screen like an app.
- **Use the big screen.** Open the site on a TV browser, laptop or tablet, tap **TV screen**, and type the room code. Previews and premieres play there. You can also AirPlay or cast your phone screen.
- **Same room?** Use **Take turns** recording so phones don't pick up each other's voices.
- **Remote?** Use **Every phone** + **All at once**, and talk over Discord or FaceTime.
- **No sound on iPhone?** Flip off silent mode, or turn the volume up. Earbuds help in Take-turns mode, so the earlier takes don't echo into your mic.
- **Video won't play?** Some YouTube owners block their videos from playing outside YouTube. The game tells you, so just pick another clip. Official "Movieclips"-style uploads usually work.

---

## Run it on your own computer

```bash
npm install
npm start            # http://localhost:3000
YOUTUBE_API_KEY=your-key npm start   # with search turned on
```

Phones need **https** to use the microphone. So to test with real phones, deploy it (Render gives you https) or use a tunnel like `cloudflared tunnel --url http://localhost:3000`.

---

## Good to know

- Up to 10 players per room. Scenes can be 3 seconds to 3 minutes long.
- Rooms and recordings live in the server's memory/temp folder. Restarting or redeploying the server ends any game in progress. Rooms clean themselves up after 20 minutes empty.
- Recordings are 24 kHz mono WAV (about 1 MB for 30 seconds), so they work on every phone.
- Clips play through YouTube's official embedded player. The game never downloads or re-hosts videos.

## How it's built

```
server/
  index.js     HTTP + Socket.IO server, take uploads, QR codes
  rooms.js     rooms, players and the game state machine
  youtube.js   YouTube Data API search proxy (keeps your key on the server)
public/
  index.html, css/app.css, fonts/, icons/, manifest.webmanifest
  js/app.js            app state, screens, recording flow, what the video area shows
  js/views.js          HTML for every screen
  js/media.js          one player for YouTube clips and direct video links
  js/audio.js          plays takes in sync with the video (Web Audio)
  js/recorder.js       mic capture lined up with the video, WAV encoding
  js/capture-worklet.js  audio-thread mic capture with exact timing
  js/ideas.js          scene ideas + quick searches
```

**Sync:** while you record, the game keeps comparing the audio clock to the video's position. It then cuts your take so it starts exactly at the scene's first frame. During playback it schedules every take against the video and corrects any drift. In testing, takes landed within about 20 ms of the picture.
