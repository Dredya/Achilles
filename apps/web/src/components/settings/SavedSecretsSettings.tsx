import {
  AuthProvidersManageScope,
  SAVED_SECRET_NAME_MAX_LENGTH,
  type EnvironmentId,
  type SavedSecret,
} from "@t3tools/contracts";
import { secretRequestFailureMessage } from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { PlusIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SavedSecretsSettings({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = environment;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const supported = environment.serverConfig?.savedSecrets === true;
  const query = useEnvironmentQuery(
    supported && canManage ? serverEnvironment.savedSecrets({ environmentId, input: {} }) : null,
    messages,
  );
  // The empty name adds a secret; any other one gets a new value.
  const [editing, setEditing] = useState<string | null>(null);
  const secrets = query.data?.secrets;

  return (
    <SettingsSection
      {...setting("saved-secrets")}
      headerAction={
        secrets !== undefined ? (
          <Button size="xs" variant="outline" onClick={() => setEditing("")}>
            <PlusIcon className="size-3" aria-hidden />
            <T>Add secret</T>
          </Button>
        ) : null
      }
    >
      {secrets === undefined ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          {environment.serverConfig !== null && !supported ? (
            <T>
              Update Achilles on <Var>{environment.label}</Var> to save secrets there.
            </T>
          ) : !canManage ? (
            <T>This device is not allowed to manage saved secrets.</T>
          ) : (
            (query.error ?? <T>Loading saved secrets…</T>)
          )}
        </p>
      ) : secrets.length === 0 ? (
        <SettingsRow
          title={gt("No saved secrets.")}
          description={gt(
            "Add one here, or check “Save for next time” when an agent asks for a secret in a chat.",
          )}
        />
      ) : (
        secrets.map((secret) => (
          <SettingsRow
            key={secret.name}
            title={<span className="min-w-0 wrap-anywhere">{secret.name}</span>}
            description={
              <T>
                Saved{" "}
                <Var>
                  <RelativeTime timestamp={new Date(secret.savedAt).toISOString()} />
                </Var>
              </T>
            }
            control={
              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => setEditing(secret.name)}>
                  <T>Replace</T>
                </Button>
                <DeleteSavedSecretButton environmentId={environmentId} name={secret.name} />
              </div>
            }
          />
        ))
      )}
      {editing !== null && secrets !== undefined ? (
        <SavedSecretDialog
          environmentId={environmentId}
          environmentLabel={environment.label}
          name={editing}
          secrets={secrets}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Mounted per open, so a typed value never outlives its dialog. */
function SavedSecretDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** Empty when adding. */
  readonly name: string;
  readonly secrets: ReadonlyArray<SavedSecret>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const adding = props.name === "";
  const [name, setName] = useState(props.name);
  const [secret, setSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveSecret = useAtomCommand(serverEnvironment.saveSecret, {
    label: "save secret",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const input = { name: name.trim(), secret: secret.trim() };
  const taken = adding && props.secrets.some((saved) => saved.name === input.name);
  const canSave = input.name !== "" && input.secret !== "" && !taken && !submitting;

  const save = async () => {
    if (!canSave) return;
    setSubmitting(true);
    setError(null);
    const result = await saveSecret({ environmentId: props.environmentId, input });
    setSubmitting(false);
    if (result._tag === "Success") {
      props.onClose();
    } else if (!isAtomCommandInterrupted(result)) {
      setError(secretRequestFailureMessage(squashAtomCommandFailure(result), messages));
    }
  };

  const problem = taken ? gt("A secret with this name is already saved.") : error;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {adding ? gt("Add secret") : gt("Replace {name}", { name: props.name })}
          </DialogTitle>
          <DialogDescription>
            <T>
              Stored in a private file on <Var>{props.environmentLabel}</Var>. The value is never
              shown here again.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="saved-secret-form"
            className="grid gap-4"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {adding ? (
              <div className="grid gap-1.5">
                <Label htmlFor="saved-secret-name">
                  <T>Name</T>
                </Label>
                <Input
                  id="saved-secret-name"
                  placeholder={gt("OpenAI API key")}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={SAVED_SECRET_NAME_MAX_LENGTH}
                  aria-invalid={taken || undefined}
                  aria-describedby={problem !== null ? "saved-secret-problem" : undefined}
                  autoFocus
                />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="saved-secret-value">
                <T>Value</T>
              </Label>
              <SecretInput
                id="saved-secret-value"
                configured={!adding}
                placeholder={gt("Paste the secret")}
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                aria-describedby={problem !== null ? "saved-secret-problem" : undefined}
                autoFocus={!adding}
              />
            </div>
            {problem !== null ? (
              <p id="saved-secret-problem" role="alert" className="text-xs text-destructive">
                {problem}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="saved-secret-form" disabled={!canSave}>
            {adding ? gt("Add secret") : gt("Replace")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DeleteSavedSecretButton(props: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
}) {
  const [open, setOpen] = useState(false);
  const deleteSecret = useAtomCommand(serverEnvironment.deleteSavedSecret, "delete saved secret");
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        <T>Delete</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Delete <Var>{props.name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>You will need to enter the value again the next time an agent asks for it.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                void deleteSecret({
                  environmentId: props.environmentId,
                  input: { name: props.name },
                });
              }}
            >
              <T>Delete secret</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
