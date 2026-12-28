# For AI agents working on this app

## Adding a built-in exercise

Every built-in exercise in `src/db/seedExercises.ts` needs its own illustration. Do not draw by hand: use [Gym-illustration-maker](https://github.com/adirz/Gym-illustration-maker), which is a dependency of this app.

1. `npx gym-illustration-maker list` shows what the library already has. The exercise `ex_<id>` uses the library illustration `<id>`.
2. If it is missing, read `npx gym-illustration-maker guide`, write the description as JSON and run `npx gym-illustration-maker check my.json` until it finds no problems.
3. `npx gym-illustration-maker render my.json -o my.png`, then look at the picture. Posture, grip, joint angles, the direction of the movement and the machine must be right. Correct it until they are.
4. Add the description to `src/library/` in the Gym-illustration-maker repository, with its name and muscles in `src/library/names.ts`, and update the dependency here.

`src/components/sketch/illustrations.test.ts` fails when a built-in exercise has no illustration.

Exercises that the AI in the app adds are drawn by that AI with the same tool: see `src/ai/drawExercise.ts`.

## Rules

- The app must work completely on the phone, without a computer or a signal. Only AI answers need the internet.
- Text shown to the user goes into `src/i18n/translations.ts`, in English and Hebrew.
- Never commit `*.local.*` files, APK files or `dist/`: they contain the owner's training log. The APK for everybody comes only from `scripts/release-apk.sh`, which builds from a clean copy of the last commit.
- Before finishing: `npx tsc --noEmit` and `npm test`.
