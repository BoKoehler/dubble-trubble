# Dubble Trouble 🎬🎙️

A party game you run entirely from your phone. Pick a movie or TV scene, watch it once with the real sound, grab a character, and record new voices over the muted clip. Then everyone watches the premiere together.

- **No PC needed.** The host starts the party on a phone. Everyone else joins with a 4-letter code.
- **Free.** No app store and no accounts. It runs in the phone's browser.
- **Same room or remote.** One main screen (the host's phone, or any TV/laptop browser) or every phone plays the video.
- **Two recording styles.** Take turns (you hear earlier takes while you record) or all at once.
- **Never get lost.** While you record, the scene is muted but the original subtitles still show, so you can see exactly when each line is said. You can also do a muted practice run first.

---

## How a round works

1. **Pick a scene.** The host searches YouTube in the game, picks from the scene ideas, or pastes a link. Then they trim it to 15–90 seconds and name the characters.
2. **Watch it.** Everyone watches the clip once with the original sound so they know how it goes.
3. **Cast it.** Players tap the character(s) they want to voice. The host can shuffle roles.
4. **Record.** The scene plays muted on your phone, with the original subtitles on, while you do your character's lines. Listen back, redo, or keep it.
5. **Premiere.** All the takes play together over the video (no subtitles this time). Throw emoji reactions, then on to the next scene.

---

## Put it online from your phone (free, about 10 minutes)

Everything below works in your phone's browser. You don't need a computer.

### 1. Deploy it on Render (free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/BoKoehler/dubble-trubble)

1. Tap the **Deploy to Render** button above (open this page on GitHub in your phone's browser).
2. Sign up for Render with **GitHub**. If it asks to connect GitHub or pick repositories, allow **dubble-trubble**.
3. Render shows a setup page for **dubble-trouble** (it reads `render.yaml` from this repo, so everything is filled in, including the **Free** plan).
4. It asks for **YOUTUBE_API_KEY**. Leave it empty for now; you can add it later (step 2).
5. Tap **Apply** / **Deploy**. Wait for it to say **Live** (a few minutes the first time).
6. Tap your service. At the top is your game's link, like `https://dubble-trouble-xxxx.onrender.com`. Open it, then **Add to Home Screen** so it opens like an app.

If the button doesn't work on your phone: in Render tap **New → Blueprint**, pick **dubble-trubble**, and continue from step 3.

> **Free plan heads-up:** Render puts free apps to sleep after 15 minutes with no visitors. The first visit on game night takes about a minute to wake it up, and after that it's fast. While a game is open, the game pings the server so it won't fall asleep mid-party.

Every time new code is pushed to this repository, Render updates the game by itself.

### 2. Turn on in-game YouTube search (free, recommended)

Without this you can still paste YouTube links. With it you can search and tap clips right in the game, and clips with subtitles get a **CC** badge.

1. On your phone, open [console.cloud.google.com](https://console.cloud.google.com/) and sign in with any Google account. Accept the terms, and create a project if it asks (any name).
2. Open [the YouTube Data API v3 page](https://console.cloud.google.com/apis/library/youtube.googleapis.com) and tap **Enable**.
3. Open [Credentials](https://console.cloud.google.com/apis/credentials) → **Create credentials** → **API key**. Copy the key.
4. Recommended: tap the key → **API restrictions** → **Restrict key** → tick **YouTube Data API v3** → **Save**.
5. In Render, open your service → **Environment** → **Add environment variable**: key `YOUTUBE_API_KEY`, value = your key → **Save**. Render restarts the game with search turned on.

The free quota covers about **95 searches a day**, and repeat searches are cached for 12 hours. No credit card needed.

> Tip: Google's console is cramped on a phone. If a button is hard to find, turn the phone sideways or use your browser's **Request desktop site**.

---

## Tips for game night

- **Add it to your home screen.** iPhone: Safari → Share → *Add to Home Screen*. Android: Chrome → ⋮ → *Add to Home screen*. Then it opens full-screen like an app.
- **Use the big screen.** Open the site on a TV browser, laptop or tablet, tap **TV screen**, and type the room code. Previews and premieres play there. You can also AirPlay or cast your phone screen.
- **Same room?** Use **Take turns** recording so phones don't pick up each other's voices.
- **Remote?** Use **Every phone** + **All at once**, and talk over Discord or FaceTime.
- **No sound on iPhone?** Flip off silent mode, or turn the volume up. Earbuds help in Take-turns mode, so the earlier takes don't echo into your mic.
- **Video won't play?** Some YouTube owners block their videos from playing outside YouTube. The game tells you, so just pick another clip. Official "Movieclips"-style uploads usually work.
- **No subtitles on a clip?** The game tells you ("Watch their mouths!"). Clips with a **CC** badge in search have subtitles someone added; many others have YouTube's automatic ones. Use **Practice** to watch the scene muted before your turn.
- **Don't want the subtitles?** Untick **Show the original subtitles** on the record screen. Your phone remembers the choice.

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
  js/media.js          the video area: YouTube (one player with subtitles, one without) and direct video links
  js/audio.js          plays takes in sync with the video (Web Audio)
  js/recorder.js       mic capture lined up with the video, WAV encoding
  js/capture-worklet.js  audio-thread mic capture with exact timing
  js/ideas.js          scene ideas + quick searches
```

**Sync:** while you record, the game keeps comparing the audio clock to the video's position. It then cuts your take so it starts exactly at the scene's first frame. If the video stalls to buffer mid-take, the part after the stall is lined up on its own, so it stays in sync. During playback it schedules every take against the video and corrects any drift. In testing, takes landed within about 10–40 ms of the picture.

**Subtitles:** the record screen uses YouTube's own subtitles (the `cc_load_policy` player setting, plus the player's caption controls as a backup). They only show if the video has subtitles, either added by the uploader or YouTube's automatic ones.
