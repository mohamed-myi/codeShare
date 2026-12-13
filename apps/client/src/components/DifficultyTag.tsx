import type { Difficulty } from "../lib/difficultyStyles.ts";
import { DIFFICULTY_COLORS } from "../lib/difficultyStyles.ts";

const FILLED_STEPS: Record<Difficulty, number> = { easy: 1, medium: 2, hard: 3 };

const STEP_FILL: Record<Difficulty, string> = {
  easy: "bg-[var(--color-difficulty-easy)]",
  medium: "bg-[var(--color-difficulty-medium)]",
  hard: "bg-[var(--color-difficulty-hard)]",
};

interface DifficultyTagProps {
  difficulty: Difficulty;
  className?: string;
}

/** Difficulty text with a 3-step bar in that difficulty's color (AC-F69). */
export function DifficultyTag({ difficulty, className = "" }: DifficultyTagProps) {
  const filled = FILLED_STEPS[difficulty];
  return (
    <span
      className={`inline-flex items-center gap-2 text-sm ${DIFFICULTY_COLORS[difficulty]} ${className}`}
      data-testid="difficulty-tag"
    >
      <span aria-hidden="true" className="inline-flex items-end gap-0.5">
        {[1, 2, 3].map((step) => (
          <span
            key={step}
            className={`inline-block w-1 rounded-[var(--radius-sm)] ${
              step === 1 ? "h-1.5" : step === 2 ? "h-2" : "h-2.5"
            } ${step <= filled ? STEP_FILL[difficulty] : "bg-[var(--color-border-strong)]"}`}
          />
        ))}
      </span>
      <span className="capitalize">{difficulty}</span>
    </span>
  );
}
