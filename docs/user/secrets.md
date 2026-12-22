# Secrets

Save secrets you use often, keep credentials in 1Password, and let agents request secrets in a private card instead of chat history.

## Save a secret for next time

When an agent asks for a secret, check **Save for next time** before you click **Save securely**. The next card that asks for the same thing offers the saved secret: click **Use saved** to answer, or use the key button beside the field to pick another one or enter a value. A saved secret is never sent without your click.

Add, replace, and delete saved secrets in **Settings → Secrets**. They are saved per environment, and only for devices allowed to manage providers. You can use them on web and desktop; the mobile card still needs a typed value.

> Note: Saved secrets are stored unencrypted in a file on the T3 Code server that only your user account can read. An agent running with full access under that account could open the file, so keep your most sensitive credentials in a password manager.

## Connect 1Password

> Note: Secret providers are in preview and may not appear in every build.

Install and sign in to the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **T3 Code server machine**. On headless or remote servers, use a [1Password service account](./secrets-1password-service-account.md) or [1Password Connect](./secrets-1password-connect.md) so `op` doesn't wait for desktop approval.

1. Open **Settings → Secrets → Add provider** (configured per environment).
2. Enter a name and the 1Password account shorthand, sign-in address (without `https://`), or ID from `op account list`.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value or select your 1Password provider and paste a reference like `op://vault/item/field`.

- Click the check button to verify a reference immediately.
- T3 Code reads secrets on demand (e.g. when starting a provider). If 1Password is locked, unlock it on the server and click **Refresh** in **Settings → Providers**.
- Removing a secret provider clears fields referencing it in T3 Code without touching 1Password.

## When an agent asks for a secret

When an agent calls `request_secret`, T3 Code displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat.

- Enter a value, or pick a saved secret or a 1Password reference if configured and permitted, and click **Save securely**, or **Decline**.
- Values never appear in conversation history. For T3 tools, the secret is passed directly without exposing it to the agent; for shell commands, the card tells you that the value is written to a private temporary file readable by the agent's commands for ~24 hours.
