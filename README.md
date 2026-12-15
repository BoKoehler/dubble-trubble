# Dubble Trouble 🎬🎙️

A party game you run entirely from your phone. Pick a movie or TV scene, watch it once with the real sound, grab a character, and record new voices over the muted clip. Then everyone watches the premiere together.

- **No PC needed.** The host starts the party on a phone. Everyone else joins with a 4-letter code.
- **Free.** No app store and no accounts. It runs in the phone's browser.
- **Same room or remote.** One main screen (the host's phone, or any TV/laptop browser) or every phone plays the video.
- **Record one line at a time.** Tap **👂 Hear it** to hear the original line with sound, then **🎙️ Record it**. The scene starts a couple of seconds early to get you ready, then plays straight back with your voice. Go again until it's perfect, then on to the next line.
- **Four recording styles.** The host picks one in the lobby:
  - **🎯 Line by line** (the default): everyone works through their own lines on their own phone.
  - **👥 Line by line, together**: the whole group goes one line at a time. Each line plays back on the main screen for everyone, and the host moves on when it's good.
  - **🎙️ Whole scene, take turns**: one person records the whole scene at a time, hearing the earlier takes.
  - **👯 Whole scene, all at once**: everyone records the whole scene at the same moment.
- **Never get lost.** While you record, the scene is muted but the original subtitles still show. A **cue track** under the video shows who talks when, and a badge on the video counts you in: *Your line in 3… 2… 1… 🎙️ YOUR LINE*.
- **Fix just the bad bit.** After a take you see which of your lines you hit ("You hit 7 of 9"). Tap a missed line and redo only that part. It gets patched into your take.

---

## How a round works

1. **Pick a scene.** The host searches YouTube in the game, picks from the scene ideas, or pastes a link. Then they trim it to 15–90 seconds and name the characters.
2. **Watch it.** Everyone watches the clip once with the original sound so they know how it goes. While it plays, **hold a character's name for as long as they talk**. Everyone's marks build the cue track (it's optional, but it makes recording much easier).
3. **Cast it.** Players tap the character(s) they want to voice. The host can shuffle roles.
4. **Record.** Line by line, each of your lines goes: 👂 hear the original, 🎙️ record it, hear it back, then ↺ again or ✓ next. If nobody marked your character's lines, the scene is split into parts of about 5 seconds instead. While you record, the scene plays muted with the original subtitles on, the cue track scrolls under the video (your lines in gold, your voice drawn live), and the badge counts you in. When you're done: see your hits, listen to the whole thing, go back to any line, or keep it. You can even reopen a saved take to fix a part while the others are still recording. Prefer the live feel? Record the whole scene in one go instead.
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
- **Same room?** **Line by line, together** is the most fun: everyone hears each line back on the main screen, and nobody's mic picks up someone else. With plain **Line by line**, spread out a bit or use earbuds, since everyone records at once.
- **Remote?** Use **Every phone** with **Line by line** or **All at once**, and talk over Discord or FaceTime.
- **No sound on "Hear it"?** Some phones won't start a video with sound by itself. If the video says *Tap ▶ on the video to hear the line*, tap the video once.
- **No sound on iPhone?** Flip off silent mode, or turn the volume up. Earbuds help in Take-turns mode, so the earlier takes don't echo into your mic.
- **Video won't play?** Some YouTube owners block their videos from playing outside YouTube. The game tells you, so just pick another clip. Official "Movieclips"-style uploads usually work.
- **No subtitles on a clip?** The game tells you ("Watch their mouths!"). Clips with a **CC** badge in search have subtitles someone added; many others have YouTube's automatic ones. Use **Practice** to watch the scene muted before your turn.
- **Don't want the subtitles?** Untick **Show the original subtitles** on the record screen. Your phone remembers the choice.
- **Mark the lines.** It takes one watch: each person holds the name of one or two characters while they talk. If nobody marked a character, earlier takes still show on the track (in take-turns mode), and you can mark lines during a **Practice** run too.
- **Practice with sound.** Tap **🎧 With sound** to rehearse with the original audio. Use earbuds if someone else is recording.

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
  rooms.js     rooms, players and the game state machine (including line by line, together)
  wav.js       reads and writes WAV files, patches one recorded line into a take
  youtube.js   YouTube Data API search proxy (keeps your key on the server)
public/
  index.html, css/app.css, fonts/, icons/, manifest.webmanifest
  js/app.js            app state, screens, recording flow, what the video area shows
  js/views.js          HTML for every screen
  js/media.js          the video area: YouTube (one player with subtitles, one without) and direct video links
  js/audio.js          plays takes in sync with the video (Web Audio)
  js/recorder.js       mic capture lined up with the video, splicing in part redos, WAV encoding
  js/cues.js           the cue track: voice detection, scoring your lines, drawing the lanes, splitting into lines
  js/capture-worklet.js  audio-thread mic capture with exact timing
  js/ideas.js          scene ideas + quick searches
```

**Sync:** while you record, the game keeps comparing the audio clock to the video's position. It then cuts your take so it starts exactly at the scene's first frame. If the video stalls to buffer mid-take, the part after the stall is lined up on its own, so it stays in sync. During playback it schedules every take against the video and corrects any drift. In testing, takes landed within about 10–40 ms of the picture.

**Line by line:** each line is recorded with the same synced recorder, from a couple of seconds before it, then patched into your full-length take with a short crossfade. So the premiere plays it exactly where it was said. In *together* mode each phone sends just its new line, and the server patches it into that player's take.

**Cue track:** YouTube never lets a website hear a video's sound, so the game can't detect the original voices by itself (and downloading clips is against YouTube's rules). Instead, players mark the lines by holding a character's name while the scene plays. Each phone's mark is timed against the main screen's video clock. The track also shows when earlier takes have someone talking, detected from their recordings. Your score counts a line as hit when you're talking for a good part of it, with a little slack for being early or late.

**Subtitles:** the record screen uses YouTube's own subtitles (the `cc_load_policy` player setting, plus the player's caption controls as a backup). They only show if the video has subtitles, either added by the uploader or YouTube's automatic ones.
