# IronPulse Coach API Protocol (`ironpulse-coach-v1`)

IronPulse isolates all AI integrations behind a **read-only context + validated proposal boundary**.
An AI (Gemini, Claude, a custom HTTP backend, or an external assistant) **never gets direct write access** to the app state or SQLite database.

## Security & Trust Model

1. **Read-Only Context Export**: IronPulse sends only the data scopes enabled in the user's permission settings (`cycleSlots`, `muscleRecovery`, `recentWorkouts`, `trainingLog`, `trackedLifts`, `readinessInsights`, `availableExerciseCatalog`).
2. **Strict Schema & Bounds Validation**: Every incoming proposal passes through `validateCoachApiResponse()`, which rejects unknown action types, invalid slot/exercise IDs, disabled permission scopes, and out-of-range physiological values (e.g., weight `0–500 kg`, sets `1–10`, reps `1–100`).
3. **Human-in-the-Loop Approval Gate**: Validated proposals land in the local `ai_proposals` inbox with `status = "pending"`. Nothing changes in SQLite until the user reviews the diff / edits fields and clicks **Approve & Apply**.
4. **Immutable Audit Log & Undo**: Approved changes store a `beforeSnapshot` and write an entry to `ai_audit_log`, allowing 1-tap revert.

## HTTP Endpoint Contract (Custom Coach Server)

Configure your endpoint URL + optional Bearer token in **Coach API → Connection**.

### Request (`POST <endpointUrl>`)
```json
{
  "protocol": "ironpulse-coach-v1",
  "intent": "create_training_set",
  "userMessage": "Add this plate-loaded chest press machine to Heavy Push at 60kg x 6 reps",
  "context": {
    "protocol": "ironpulse-coach-v1",
    "generatedAt": "2026-12-26T18:45:00.000Z",
    "profile": { "unitSystem": "kg", "bodyweightKg": 78, "cycleLengthDays": 10, "aerobicWeeklyTargetMin": 120, "activeGymName": "Main Commercial Gym" },
    "cycleSlots": [ ... ],
    "muscleRecovery": [ ... ],
    "recentWorkouts": [ ... ],
    "trainingLog": "<text>",
    "trackedLifts": [ ... ],
    "availableExerciseCatalog": [ ... ]
  },
  "imageAttachment": {
    "mimeType": "image/jpeg",
    "base64": "<optional base64 image>"
  }
}
```

### Response (`200 OK`, `application/json`)
```json
{
  "protocol": "ironpulse-coach-v1",
  "coachMessage": "I identified a Hammer Strength Iso-Lateral Chest Press and drafted a 4x6 starting set for S1 Heavy Push.",
  "proposals": [
    {
      "title": "Add Iso-Lateral Chest Press (4×6 @ 60kg)",
      "summary": "Matches S1 Heavy Push; starts conservatively at 60kg with 180s rest.",
      "payload": {
        "kind": "create_training_set",
        "name": "Hammer Strength Iso-Lateral Chest Press",
        "aliases": ["converging chest press"],
        "category": "strength",
        "movementPattern": "horizontal_push",
        "equipmentType": "plate_loaded_machine",
        "stabilityTier": 1,
        "resistanceProfile": "bell",
        "isUnilateral": false,
        "defaultIncrementKg": 2.5,
        "conversionFactor": 0.95,
        "primaryMuscles": ["mid_chest"],
        "secondaryMuscles": ["front_delts", "triceps"],
        "instructions": "Set seat so handles align with mid-chest; drive evenly.",
        "initialSets": 4,
        "initialWeightKg": 60,
        "initialReps": 6,
        "initialRestSec": 180,
        "targetSlotId": "slot_1_s1_push",
        "imagePath": null,
        "rationale": "Guided plate-loaded press fits low-rep heavy strength safely."
      }
    }
  ]
}
```

## Claude Subscription Bridge

With the **Claude subscription** provider, the app sends the same `CoachApiRequest` to the server that serves it, and that server runs the user's own Claude Code. The code is in `bridge/`, attached to `vite` and `vite preview` as a plugin.

| Path (`POST`, same origin) | Body | Answer |
| --- | --- | --- |
| `/api/claude/status` | `{}` | `{ "version", "signedIn", "plan" }`; uses no plan usage |
| `/api/claude/draw` | `{ "turn": { "request", "last" }, "model" }`, one step of drawing an exercise; see `readTurn` and `buildQuestion` in [Gym-illustration-maker](https://github.com/adirz/Gym-illustration-maker) | `{ "plan", "good", "illustration" }` |
| `/api/claude/coach` | `{ "request": CoachApiRequest, "model": "default" \| "opus" \| "sonnet" \| "haiku", "scopes": { "allowInsights", "allowTrainingChanges", "allowCreateTrainingSet" }, "language": "en" \| "he" }` | `CoachApiResponse` |

Errors come back as `{ "error": "message for the user" }`.

- **Access**: every call needs `Authorization: Bearer <pairing code>`. Calls from another origin are refused, and one coach request and one drawing run at a time.
- **Credentials**: Claude Code does its own sign-in. The bridge never reads or stores Claude credentials, reports only the plan name, and removes `ANTHROPIC_*` variables so an API key is not used by accident.
- **Limits on Claude**: it runs with no tools, no plugins, no project files and no saved session, in an empty folder. The bridge writes the prompt itself and accepts only coach requests and drawing steps.
- **Output**: a JSON schema built from the user's scopes and cycle slots shapes the answer. The bridge turns that into a `CoachApiResponse`, which then goes through `validateCoachApiResponse()` and the approval inbox like any other.

## Units and Names

- **Muscles**: `upper_chest`, `mid_chest`, `lower_chest`, `front_delts`, `side_delts`, `rear_delts`, `lats`, `upper_back`, `lower_back`, `biceps`, `triceps`, `forearms`, `quads`, `hamstrings`, `glutes`, `calves`, `abs`, `obliques`, `cardio_system`. The older names `chest` and `core` are still accepted and read as `mid_chest` and `abs`.
- **Reps or seconds**: `cycleSlots[].exercises[].unit` is `"reps"` or `"seconds"`. For seconds, `repMin` and `repMax` are hold times.
- **Weights** are in kilograms. A dumbbell pair is logged as the weight of one dumbbell. A barbell or plate-loaded machine is logged as the total, bar or empty machine included. For bodyweight lifts the weight is what is added to the body.
- **`trainingLog`** is plain text, the same as **Settings → For any AI**. It gives plan and result of every set side by side, notes, pulse checks with the moment they were taken, cardio settings and the next 10 days. The last 15 workouts come set by set, older ones as one line each.
- **`trackedLifts[].currentE1rmKg`** is the weight moved, so it includes bodyweight when `includesBodyweight` is `true`.
- **`muscleRecovery[].targetSets10d`** is the range the app aims for. Sets count 1 for the main muscle and 0.5 for a helper.
- Birth year, age and the choice of strength table are never part of the context.

## Supported Proposal Kinds

- `insight`: Read-only coaching observation (`category`, `severity`, `headline`, `details`, `metricsReferenced`).
- `change_training`: Structured diff (`action`: `update_slot_exercise` | `replace_slot_exercise` | `add_exercise_to_slot` | `update_slot_cardio`, `targetSlotId`, optional `newSets`, `newRepMin`, `newRepMax`, `newRestSec`, `newAerobicTargetMin`, `weightAdjustmentPct`, `rationale`).
- `create_training_set`: New exercise/machine + initial set prescription (`imagePath`, `name`, `initialWeightKg`, `initialReps`, `initialSets`, `initialRestSec`, `targetSlotId`, muscles, equipment, instructions, optional `illustration`).

## Illustrations of New Exercises

`create_training_set` can carry an `illustration`: a description in the format of [Gym-illustration-maker](https://github.com/adirz/Gym-illustration-maker), for example `{ "like": "db_ohp", "start": { "arm": { "hand": [22, -8, -8], "elbow": "forward down" } } }`. `npx gym-illustration-maker guide` prints the whole format. A description with mistakes is ignored.

Without one, the app does this after the user approves the exercise:

1. It shows the closest illustration from the library. When the names match, that is the end of it.
2. Otherwise it asks the connected AI (the one chosen for the coach, or Gemini when the coach is a custom server and a Gemini key is saved) to draw the exercise. The AI gets the name, equipment, muscles, instructions and machine photo, never training data.
3. The drawing is stored with the exercise and is part of backups. Until it is ready, or when it fails, the closest one stays and the exercise says so.
