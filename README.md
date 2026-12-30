# IronPulse — Adaptive Gym Workout App

An offline-first Android app (also usable in the browser) for adaptive strength, hypertrophy, and aerobic training.

## Features

- **Nine Training Plans**: from three full-body days a week to six push/pull/legs days, short workouts, a cardio plan, a dumbbells-only plan and the 10-day balance. Every plan covers all muscles, and every lifting day has direct abs or obliques work. Switch under **Plan → Change plan**; history and your own changes to each plan are kept.
- **Quick Start**: **Today** shows the next workout of your plan, ready to start with one tap. Before starting you can change its exercises, order, sets, reps, weight and rest for that day, or start an empty workout and add exercises as you go. Permanent changes are made in the **Plan** tab. Started late? Tap the clock to move the start.
- **Recommended Exercises**: adding an exercise opens on a list for that day. It favors muscles that are short of sets and spares those the next day trains, with the reason next to each. It works offline; **Ask the AI** gives its own picks, for a wish such as "something for grip".
- **Search**: finds exercises by name, nickname, muscle or equipment, in English and Hebrew, and forgives typing mistakes. The Form Lab, Swap, Add exercise and Machines screens all use it.
- **Text Size**: four sizes under **Settings → Text size and language**.
- **On-Device Adaptive Auto-Adjustment**:
  - You enter only the weight and reps you did. The app keeps its own suggestion next to the result, and learns from the difference: a bench press that was too easy also raises the incline press planned for next week.
  - The length of a workout includes lifting, rests, setting up and cardio, and adjusts to your own pace.
  - A pulse check keeps its moment, such as 45 s after set 2, because the same number means something else a minute later.
  - 10-second daily readiness check-in (time of day, freshness, sleep, soreness, hours since last workout, time budget, and focus override) with an online Bayesian linear model that personalizes to your circadian & recovery patterns.
  - Live intra-workout set recalibration & smart adaptive rest timer (with Screen Wake Lock + Android haptic vibration).
- **Next 10 Days**: the **Plan** tab shows every coming day with its date, exercises, weights and reps. Open a day to change it before you train; your changes stay until that workout is done. The rest is worked out again after every workout and every change.
- **Cardio in Plain Words**: incline and speed for a treadmill, a level for other machines, and how it should feel. The next session starts from the settings and pulse of the last one.
- **Notes**: on a set, on cardio and on the whole workout. The AI reads them too.
- **Bar, Machine and Added Weight**: every weight is split into the empty bar or machine and what you add, with the plates for each side. Set the empty weight and the smallest step per machine and gym; a wrong empty weight can be corrected in the logged sets too. Suggested weights are always loadable.
- **Score and Progress**: the Iron Score (0–1000) combines strength for your bodyweight and age, muscle balance and consistency. XP, levels, records, badges and weekly streaks come from your logged workouts. Enter bodyweight and birth year on the **Today** or **Settings** screen to unlock the score.
- **100% Local-First SQLite Storage**: Runs SQLite 3 compiled to WebAssembly (`sql.js`) saved on the phone (in the browser version: OPFS with IndexedDB fallback) plus 1-tap `.sqlite` and `.json` backup/restore. The `.json` holds only what is yours, not the built-in exercises and plans.
- **Readable by Any AI**: **Settings → For any AI** shares your training as a short text, a few kilobytes for a workout. The AI in the **Coach** tab gets the same text by itself.
- **Machine Discovery & Equivalent Alternatives**:
  - Search 99 built-in exercises, machines, and cardio modalities offline, or **snap a photo of a gym machine** to have your AI identify and add it. The photo is saved first: when the AI is busy or the connection drops, the app tries again by itself, also after a restart, and **Try again** never needs a new photo. A machine you already have is shown next to your photo, and you say whether it is the same one.
  - **Swap** ranks biomechanically equivalent alternatives available at your active gym profile and auto-translates the weight.
- **Any AI as Your Coach**: Claude, ChatGPT, Grok or Gemini, with your own API key. Every plan change it suggests waits for your approval. When the service is busy or slow, the app asks up to three times; with Gemini, the second try goes to another Gemini model.
- **Exercise Demos**: every exercise has its own 3D-view sketch of the lifter, the real machine and the load; tap it to play the movement on a loop, with muscles and form cues. Works offline.
- **New Exercises Get a Drawing Too**: when your AI adds an exercise, it also draws it with [Gym-illustration-maker](https://github.com/adirz/Gym-illustration-maker), looks at the result and corrects itself. That takes 2 to 5 questions. **Correct with AI** under any demo changes a drawing the way you describe.
- **Hybrid Video Form Coaching**:
  - Local on-device **MediaPipe Pose Landmarker** extracts skeletal overlays, rep tempo, joint angles, and symmetry even offline.
  - **Your AI** returns prioritized, clickable timestamped form corrections and safety flags that feed back into weight progression.

## Install on Your Phone

IronPulse is an Android app that runs on the phone alone. Planning, logging and progress work without a signal; the AI coach needs only an internet connection.

1. On the phone, download **[IronPulse.apk](https://github.com/adirz/Gym/releases/latest/download/IronPulse.apk)** and open it.
2. Allow your browser to install apps when Android asks. Android warns about every app that does not come from the Play Store.

To update, download the file again and install it over the old one. Your workouts stay. All versions are on the [Releases](https://github.com/adirz/Gym/releases) page.

If you already logged workouts in the browser version, export a `.sqlite` backup there and restore it in the app.

### Building it yourself

On a Linux computer with Node.js 18 or later:

```bash
npm install
npm run apk
```

The first run downloads about 1 GB of Android build tools into `.android-tools` and asks you to accept Google's license. Then send `IronPulse.apk` to the phone and open it there.

Android accepts an update only when it is signed with the same key as the installed app. Your own builds are signed with the key in `~/.android/debug.keystore` on your computer, so they cannot replace the downloaded app, or the other way round. To switch, export a backup under **Settings**, uninstall the app, install the other one and restore the backup.

For the owner of this repository: raise `versionCode` and `versionName` in `android/app/build.gradle`, edit `docs/RELEASE_NOTES.md`, push, and run `scripts/release-apk.sh --publish`.

## Development

```bash
npm install
npm run dev
```

## Running Tests & Production Build

```bash
npm test
npm run build
npm run preview
```

## Plans, Starting Strength and Score

| What | Where |
|---|---|
| Exercises, their muscles and the 10-day plan | `src/db/seedExercises.ts` |
| The other eight plans | `src/db/seedPlans.ts` |
| Target range of sets per muscle | `src/engine/volumeTargets.ts` |
| Starting strength and machine weights | `src/db/startingPoint.ts` |
| Which illustration an exercise shows | `src/components/sketch/illustrations.ts` |
| Strength standards by bodyweight and age | `src/engine/standards.ts` |
| Score, XP, records and badges | `src/engine/progress.ts` |
| Length of a workout | `src/engine/pace.ts` |
| What is learned from a workout | `src/engine/learning.ts` |
| Next 10 days | `src/engine/forecast.ts` |
| Your changes to a coming workout | `src/engine/dayEdits.ts` |
| Whether a new machine is already there | `src/engine/sameExercise.ts` |
| Recommended exercises | `src/engine/recommend.ts` |
| Text for an AI | `src/engine/trainingLog.ts` |

- To start from your own training log instead of careful guesses, copy `src/db/startingPoint.example.ts` to `src/db/startingPoint.local.ts` and fill in your numbers before building. Git ignores that file. The APK contains the numbers, so do not share an APK built with it; `scripts/release-apk.sh` builds one without them.
- A set counts 1 for a main muscle, 0.5 for a helper and 0.25 for a stabilizer.
- `src/db/seedPlans.test.ts` fails when a change to a plan or to a muscle map takes a muscle out of its target range, or when the 10-day plan works the legs two days in a row, cardio included.
- An upgrade from an older version keeps logged workouts and any plan day you edited. **Plan → Undo all my changes to this plan** puts the original days back.

## Choose Your AI

The AI answers inside the app, straight from the phone. It handles coach questions, machine photos, form videos and drawings of new exercises.

| AI | Where to get the key | Cost |
|---|---|---|
| Gemini | [Google AI Studio](https://aistudio.google.com/apikey) | Flash models have a free tier |
| Claude | [Claude Console](https://platform.claude.com/settings/keys) | Prepaid credit |
| ChatGPT | [OpenAI Platform](https://platform.openai.com/api-keys) | Prepaid credit |
| Grok | [xAI Console](https://console.x.ai/team/default/api-keys) | Prepaid credit |

1. Create an API key at one of these services. For Claude, ChatGPT and Grok, add some credit first.
2. In IronPulse, open the **Coach** tab, pick the AI and paste the key.
3. Tap **Save and test**. The test is free.

You can add a key for each AI and switch between them at any time.

Good to know:

- A Claude Pro or Max, ChatGPT Plus or Pro, or SuperGrok plan does not cover these requests. They are paid from the credit on the API account.
- On Gemini's free tier, Google may use what you send to improve its products.
- Gemini watches the whole form video. The other three review up to 12 still frames from it.
- Keys are saved on the phone and are left out of every backup. Backups made with version 1.1 or older can contain the Gemini key, so do not share those.
- Claude Opus, the default Claude model, keeps requests on Anthropic's servers for 30 days.
- Without a key or a signal, everything else still works: planning, logging, readiness learning and machine alternatives.

### Using your Claude plan through a home computer

The browser version can use your Claude plan instead of an API key, through Claude Code on a computer that stays switched on at home. The Android app does not offer this.

1. Install [Claude Code](https://claude.com/claude-code) on the computer and sign in once with `claude auth login`.
2. Install [Tailscale](https://tailscale.com) on the computer and the phone, with the same account on both. In its [console](https://console.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS Certificates**. This puts the computer's name in a public list of certificates.
3. On the computer, run `npm run build` and `npm run preview`, and leave it running. Then run `sudo tailscale serve --bg 4173` once.
4. Open the `https://….ts.net` address it prints in Chrome on the phone and tap **Menu → Install app**.
5. In the **Coach** tab, open **Other ways to connect**, pick **Claude via my computer** and enter the pairing code shown in the terminal.

The pairing code keeps other people on your network from using your plan. It is saved in `~/.config/ironpulse/claude-pairing-code`; delete that file and restart to get a new one. This is for your own use only: Anthropic does not allow running other people's requests on a subscription.
