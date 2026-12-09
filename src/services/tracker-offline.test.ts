import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  addWorkout,
  deleteWorkout,
  getWorkouts,
  importWorkouts,
  queryAllSingleExercise,
  updateCurrentWorkout,
  updateExercise,
  updateWorkout,
} from "./tracker";
import { parseExercise } from "../util/parseExercise";
import { WorkoutDataType } from "../types";

// Offline, a commit stays open until the device reconnects, while the cache
// shows the write at once. Every write here has to return without waiting
// for the commit, so no spinner or form waits on the network.
const fake = await vi.hoisted(async () =>
  (await import("./testing/fakeFirestore")).createFakeFirestore(),
);

vi.mock("firebase/firestore", () => fake.module);
vi.mock("./firestore", () => ({
  auth: { currentUser: { uid: "u1" } },
  db: {},
}));
vi.mock("./auth", () => ({ updateUserActivity: async () => {} }));
vi.mock("react-hot-toast", () => ({ default: { error: vi.fn() } }));

const setOnline = (onLine: boolean) =>
  Object.defineProperty(window.navigator, "onLine", {
    value: onLine,
    configurable: true,
  });

const workoutDoc = (id: string) =>
  fake.docs.get(`usersData/u1/workouts/${id}`) as WorkoutDataType | undefined;
const userDoc = () =>
  fake.docs.get("usersData/u1") as
    | {
        workoutTitles?: Record<string, number>;
        exerciseTitles?: Record<string, number>;
      }
    | undefined;

const workout = (name: string, lines: string[]): WorkoutDataType => ({
  id: `w-${name}`,
  name,
  date: new Date(2026, 9, 1).getTime(),
  exercises: lines.map((line, i) => parseExercise(line, `w-${name}-ex-${i}`)),
});

beforeEach(() => {
  fake.docs.clear();
  fake.batchSizes.length = 0;
  fake.state.failCommit = false;
  fake.state.commits = 0;
  fake.state.countFails = true;
  fake.openCommits.length = 0;
  // Every commit stays open, as with the network off.
  fake.state.openAfter = 0;
  setOnline(false);
});

describe("with the network off", () => {
  it("adds a workout and returns it while the commit is still open", async () => {
    const saved = await addWorkout("Push", [{ id: "e1", text: "bench 135 5" }]);

    expect(saved).toBeDefined();
    expect(fake.openCommits).toHaveLength(1);
    expect(workoutDoc(saved!.id)!.name).toBe("push");
    expect(userDoc()!.workoutTitles).toEqual({ push: 1 });
  });

  it("edits an exercise and a title while the commits are still open", async () => {
    const [stored] = await importWorkouts([workout("push", ["bench 135 5"])]);

    const list = await updateExercise(
      stored,
      parseExercise("row 100 5", stored.exercises[0].id),
    );
    await updateWorkout(stored, { name: "pull" });

    expect(list[0].name).toBe("row");
    expect(workoutDoc(stored.id)!.name).toBe("pull");
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0, row: 1 });
    expect(fake.openCommits).toHaveLength(3);
  });

  it("deletes a workout from the cache while the commit is still open", async () => {
    const [stored] = await importWorkouts([workout("push", ["bench 135 5"])]);

    await deleteWorkout(stored.id);

    expect(workoutDoc(stored.id)).toBeUndefined();
    expect(userDoc()!.workoutTitles).toEqual({ push: 0 });
    expect(fake.openCommits).toHaveLength(2);
  });

  it("deletes exercise docs the cache query misses, by the workout doc", async () => {
    const [stored] = await importWorkouts([workout("push", ["bench 135 5"])]);
    // The cache holds the workout but not its exercise docs.
    fake.docs.delete(`usersData/u1/exercises/${stored.exercises[0].id}`);

    await deleteWorkout(stored.id);

    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0 });
  });

  it("imports and returns while the commit is still open", async () => {
    const imported = await importWorkouts([
      workout("a", ["curl 20 10"]),
      workout("b", ["curl 25 10"]),
    ]);

    expect(imported).toHaveLength(2);
    expect(fake.openCommits).toHaveLength(1);
  });

  it("saves the draft form without waiting, so the form can reset", async () => {
    await updateCurrentWorkout("", []);

    expect(fake.docs.get("usersData/u1")).toEqual({
      currentWorkout: { workoutTitle: "", exercises: [] },
    });
  });

  it("loads a workout page when the count fails", async () => {
    await importWorkouts([workout("push", ["bench 135 5"])]);

    const res = await getWorkouts(15, null, null);

    expect(res!.data.map((w) => w.name)).toEqual(["push"]);
    expect(res!.totalResults).toBeNull();
  });

  it("loads an exercise history page when the count fails", async () => {
    await importWorkouts([workout("push", ["bench 135 5"])]);

    const res = await queryAllSingleExercise("bench", 5, null);

    expect(res!.data).toHaveLength(1);
    expect(res!.totalResults).toBeNull();
  });

  it("commits the queued writes once the network is back", async () => {
    const saved = await addWorkout("Push", [{ id: "e1", text: "bench 135 5" }]);
    setOnline(true);
    fake.openCommits.forEach((c) => c.resolve());

    expect(workoutDoc(saved!.id)!.writeId).toEqual(expect.any(String));
  });
});
