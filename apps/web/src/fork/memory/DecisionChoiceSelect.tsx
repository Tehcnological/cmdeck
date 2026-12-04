import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { LESSON_CHOICES, type LessonChoice } from "./lessons.logic";

/** A project's Off / Local model only / Any model select, shared by every decision point's rows. */
export function DecisionChoiceSelect({
  value,
  labels,
  ariaLabel,
  disabled,
  onChange,
  choices = LESSON_CHOICES,
}: {
  readonly value: LessonChoice;
  readonly labels: Record<LessonChoice, string>;
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly onChange: (next: LessonChoice) => void;
  readonly choices?: ReadonlyArray<LessonChoice>;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(selected) => {
        const next = choices.find((option) => option === selected);
        if (next !== undefined && next !== value) onChange(next);
      }}
    >
      <SelectTrigger aria-label={ariaLabel} className="min-w-40" size="xs">
        <SelectValue>{labels[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {choices.map((option) => (
          <SelectItem key={option} value={option}>
            {labels[option]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
