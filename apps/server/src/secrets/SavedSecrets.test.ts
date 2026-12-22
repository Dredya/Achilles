import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SavedSecrets from "./SavedSecrets.ts";

const layerWith = (stored: Map<string, Uint8Array>) =>
  SavedSecrets.layer.pipe(
    Layer.provide(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: (name) => Effect.yieldNow.pipe(Effect.as(Option.fromNullishOr(stored.get(name)))),
        set: (name, value) => Effect.sync(() => void stored.set(name, value)),
      }),
    ),
  );

it.effect("saves under a name, replaces on the same name, and lists without values", () =>
  Effect.gen(function* () {
    const saved = yield* SavedSecrets.SavedSecrets;
    // Racing saves must not drop one another.
    yield* Effect.all(
      [
        saved.save({ name: "OpenAI", secret: "old" }),
        saved.save({ name: "GitHub", secret: "ghp" }),
      ],
      { concurrency: "unbounded" },
    );
    yield* saved.save({ name: "OpenAI", secret: "new" });

    const listed = yield* saved.list;
    assert.deepEqual(
      listed.map((secret) => Object.keys(secret).toSorted()),
      [
        ["name", "savedAt"],
        ["name", "savedAt"],
      ],
    );
    assert.deepEqual(
      listed.map((secret) => secret.name),
      ["GitHub", "OpenAI"],
    );
    assert.deepEqual(yield* saved.read("OpenAI"), Option.some("new"));

    yield* saved.remove({ name: "OpenAI" });
    assert.deepEqual(yield* saved.read("OpenAI"), Option.none());
    assert.deepEqual(yield* saved.read("GitHub"), Option.some("ghp"));
  }).pipe(Effect.provide(layerWith(new Map()))),
);

it.effect("an unreadable file is kept, and its text stays out of the error", () => {
  const damaged = new TextEncoder().encode('[{"name":"OpenAI","value":"sk-live"');
  const stored = new Map([["saved-secrets", damaged]]);
  return Effect.gen(function* () {
    const saved = yield* SavedSecrets.SavedSecrets;
    const error = yield* saved.save({ name: "GitHub", secret: "ghp" }).pipe(Effect.flip);
    assert.equal(error.reason, "read_failed");
    assert.isUndefined(error.cause);
    assert.strictEqual(stored.get("saved-secrets"), damaged);
  }).pipe(Effect.provide(layerWith(stored)));
});
