import {
  SavedSecret,
  SavedSecretError,
  type SavedSecretDeleteInput,
  type SavedSecretSaveInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const STORE_NAME = "saved-secrets";
const StoredSecrets = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ ...SavedSecret.fields, value: Schema.String })),
);
const encodeStored = Schema.encodeEffect(StoredSecrets);
const decodeStored = Schema.decodeUnknownEffect(StoredSecrets);

/** Secrets the user keeps to answer request cards with; only `read` returns values. */
export class SavedSecrets extends Context.Service<
  SavedSecrets,
  {
    readonly list: Effect.Effect<ReadonlyArray<SavedSecret>, SavedSecretError>;
    readonly save: (input: SavedSecretSaveInput) => Effect.Effect<void, SavedSecretError>;
    readonly remove: (input: SavedSecretDeleteInput) => Effect.Effect<void, SavedSecretError>;
    readonly read: (name: string) => Effect.Effect<Option.Option<string>, SavedSecretError>;
  }
>()("t3/secrets/SavedSecrets") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const writeLock = yield* Semaphore.make(1);

  // An unreadable file fails instead of reading as empty, or the next save would erase it.
  const load = Effect.gen(function* () {
    const bytes = yield* store
      .get(STORE_NAME)
      .pipe(Effect.mapError((cause) => new SavedSecretError({ reason: "read_failed", cause })));
    if (Option.isNone(bytes)) return [];
    return yield* decodeStored(new TextDecoder().decode(bytes.value)).pipe(
      // No cause: a decode error quotes the text it could not read, which holds the values.
      Effect.mapError(() => new SavedSecretError({ reason: "read_failed" })),
    );
  });

  const update = Effect.fn("SavedSecrets.update")(function* (
    change: (entries: typeof StoredSecrets.Type, now: number) => typeof StoredSecrets.Type,
  ) {
    const next = change(yield* load, yield* Clock.currentTimeMillis);
    const encoded = yield* encodeStored(next).pipe(Effect.orDie);
    yield* store
      .set(STORE_NAME, new TextEncoder().encode(encoded))
      .pipe(Effect.mapError((cause) => new SavedSecretError({ reason: "store_failed", cause })));
  }, writeLock.withPermits(1));

  const save: SavedSecrets["Service"]["save"] = Effect.fn("SavedSecrets.save")(function* ({
    name,
    secret,
  }) {
    yield* update((entries, savedAt) => [
      ...entries.filter((entry) => entry.name !== name),
      { name, value: secret, savedAt },
    ]);
  });

  const remove: SavedSecrets["Service"]["remove"] = Effect.fn("SavedSecrets.remove")(function* ({
    name,
  }) {
    yield* update((entries) => entries.filter((entry) => entry.name !== name));
  });

  const read: SavedSecrets["Service"]["read"] = Effect.fn("SavedSecrets.read")(function* (name) {
    const entries = yield* load;
    return Option.fromNullishOr(entries.find((entry) => entry.name === name)?.value);
  });

  return SavedSecrets.of({
    list: load.pipe(
      Effect.map((entries) =>
        entries
          .map(({ name, savedAt }) => ({ name, savedAt }))
          .toSorted((left, right) => left.name.localeCompare(right.name)),
      ),
      Effect.withSpan("SavedSecrets.list"),
    ),
    save,
    remove,
    read,
  });
});

export const layer = Layer.effect(SavedSecrets, make);
