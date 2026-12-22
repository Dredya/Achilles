import type { SavedSecret } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { KeyRoundIcon, TypeIcon } from "lucide-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

// A saved name is trimmed, so none can be a lone space.
const TYPED_VALUE = " ";

/** Picks a value typed in (`null`, an icon beside its input) or a saved secret, shown by name. */
export function SavedSecretSelect(props: {
  readonly value: string | null;
  readonly secrets: ReadonlyArray<SavedSecret>;
  readonly label: string;
  readonly disabled: boolean;
  readonly onValueChange: (name: string | null) => void;
}) {
  const gt = useGT();
  const { value } = props;
  const option = (Icon: typeof KeyRoundIcon, label: string) => (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </span>
  );
  return (
    <Select
      value={value ?? TYPED_VALUE}
      disabled={props.disabled}
      onValueChange={(next) => props.onValueChange(next === TYPED_VALUE ? null : next)}
    >
      <SelectTrigger
        size="sm"
        className={value === null ? "w-auto min-w-0 shrink-0" : "w-full min-w-0"}
        aria-label={gt("Saved secret for {label}", { label: props.label })}
      >
        <SelectValue>
          {value === null ? (
            <KeyRoundIcon className="size-3.5 shrink-0" />
          ) : (
            option(KeyRoundIcon, value)
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        <SelectItem value={TYPED_VALUE}>{option(TypeIcon, gt("Enter a value"))}</SelectItem>
        {props.secrets.map((secret) => (
          <SelectItem key={secret.name} value={secret.name}>
            {option(KeyRoundIcon, secret.name)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
