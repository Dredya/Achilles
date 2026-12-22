import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useId } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SecretInput } from "./SecretInput";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** One server's bot: two servers reading one bot's messages would take them from each other. */
export function TelegramBotSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { botToken, userId } = useEnvironmentSettings(
    environmentId,
    (settings) => settings.telegramBot,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const userIdInput = useId();
  const configured = botToken !== "";

  return (
    <>
      <SettingsRow
        {...setting("telegram-bot")}
        description={
          <T>
            Get messages in Telegram when an agent finishes, fails, or asks you something, and
            answer from there. Create a bot with @BotFather and paste its token. Message text passes
            through Telegram.
          </T>
        }
        control={
          <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
            <SecretInput
              size="sm"
              className="min-w-0 flex-1"
              configured={configured}
              disabled={!canEdit}
              value=""
              onCommit={(next) => {
                if (next.trim()) updateSettings({ telegramBot: { botToken: next.trim() } });
              }}
              aria-label={gt("Telegram bot token")}
            />
            {configured ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-destructive"
                disabled={!canEdit}
                onClick={() => updateSettings({ telegramBot: { botToken: "" } })}
                aria-label={gt("Disconnect the Telegram bot")}
              >
                <XIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        }
      />
      {configured ? (
        <SettingsRow
          title={<label htmlFor={userIdInput}>{gt("Your Telegram ID")}</label>}
          description={
            <T>
              Write to your bot and it replies with your ID. It obeys only this account, and says
              hello here once connected.
            </T>
          }
          control={
            <DraftInput
              id={userIdInput}
              size="sm"
              inputMode="numeric"
              className="w-full min-w-0 @min-[32rem]/settings-row:w-56"
              disabled={!canEdit}
              value={userId}
              onCommit={(next) => updateSettings({ telegramBot: { userId: next.trim() } })}
            />
          }
        />
      ) : null}
    </>
  );
}
