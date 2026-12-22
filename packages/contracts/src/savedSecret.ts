import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SAVED_SECRET_NAME_MAX_LENGTH = 200;

/** Unique within an environment: saving under a name in use replaces its value. */
export const SavedSecretName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SAVED_SECRET_NAME_MAX_LENGTH),
);

/** Never carries the value: no method returns one to a client. */
export const SavedSecret = Schema.Struct({
  name: SavedSecretName,
  savedAt: Schema.Number,
});
export type SavedSecret = typeof SavedSecret.Type;

export const SavedSecretsListResult = Schema.Struct({ secrets: Schema.Array(SavedSecret) });

export const SavedSecretSaveInput = Schema.Struct({
  name: SavedSecretName,
  secret: TrimmedNonEmptyString,
});
export type SavedSecretSaveInput = typeof SavedSecretSaveInput.Type;

export const SavedSecretDeleteInput = Schema.Struct({ name: SavedSecretName });
export type SavedSecretDeleteInput = typeof SavedSecretDeleteInput.Type;

const SAVED_SECRET_FAILURE_MESSAGES = {
  read_failed: "Could not read the saved secrets.",
  store_failed: "Could not store the saved secrets.",
} as const;

export class SavedSecretError extends Schema.TaggedError<SavedSecretError>()("SavedSecretError", {
  reason: Schema.Literals(["read_failed", "store_failed"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return SAVED_SECRET_FAILURE_MESSAGES[this.reason];
  }
}
