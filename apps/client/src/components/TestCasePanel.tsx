import type { CustomTestCase, TestCase } from "@codeshare/shared";
import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

interface TestCasePanelProps {
  testCases: TestCase[];
  customTestCases?: CustomTestCase[];
  parameterNames?: string[];
  onAddTestCase?: (testCase: CustomTestCase) => void;
  canAddMore?: boolean;
  /** The form's typed values, when the page keeps them across remounts (AC-M7b). */
  draft?: TestCaseDraft;
  onDraftChange?: (draft: TestCaseDraft) => void;
}

export function TestCasePanel({
  testCases,
  customTestCases = [],
  parameterNames = [],
  onAddTestCase,
  canAddMore = false,
  draft,
  onDraftChange,
}: TestCasePanelProps) {
  const keyedCustomTestCases = buildKeyedCustomTestCases(customTestCases);

  if (testCases.length === 0 && customTestCases.length === 0 && parameterNames.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <p className="text-sm text-[var(--color-text-tertiary)]">No test cases yet.</p>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto px-4 py-5" data-testid="testcases-panel">
      {testCases.length > 0 && (
        <>
          <h2 className="mb-3 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
            Test Cases
          </h2>
          <div className="space-y-4">
            {testCases.map((tc, i) => (
              <div
                key={tc.id}
                className="border-l border-[var(--color-border-subtle)] pl-4 text-xs"
              >
                <div className="mb-2 text-[var(--color-text-tertiary)]">Case {i + 1}</div>
                <div className="space-y-1">
                  {Object.entries(tc.input).map(([key, value]) => (
                    <div key={key} className="flex gap-1">
                      <span className="font-medium text-[var(--color-text-tertiary)]">{key}:</span>
                      <span className="font-mono text-[var(--color-text-secondary)]">
                        {formatValue(value)}
                      </span>
                    </div>
                  ))}
                  <div className="flex gap-1 border-t border-[var(--color-border-subtle)] pt-1">
                    <span className="font-medium text-[var(--color-text-tertiary)]">Expected:</span>
                    <span className="font-mono text-[var(--color-text-secondary)]">
                      {formatValue(tc.expectedOutput)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {customTestCases.length > 0 && (
        <div className="mt-3">
          <h2 className="mb-3 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
            Custom Test Cases
          </h2>
          <div className="space-y-4">
            {keyedCustomTestCases.map(({ testCase: ct, key }, i) => (
              <div key={key} className="border-l border-[var(--color-border-subtle)] pl-4 text-xs">
                <div className="mb-2 text-[var(--color-text-secondary)]">Custom {i + 1}</div>
                <div className="space-y-1">
                  {Object.entries(ct.input).map(([key, value]) => (
                    <div key={key} className="flex gap-1">
                      <span className="font-medium text-[var(--color-text-tertiary)]">{key}:</span>
                      <span className="font-mono text-[var(--color-text-secondary)]">
                        {formatValue(value)}
                      </span>
                    </div>
                  ))}
                  <div className="flex gap-1 border-t border-[var(--color-border-subtle)] pt-1">
                    <span className="font-medium text-[var(--color-text-tertiary)]">Expected:</span>
                    <span className="font-mono text-[var(--color-text-secondary)]">
                      {formatValue(ct.expectedOutput)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {parameterNames.length > 0 && canAddMore && onAddTestCase && (
        <AddTestCaseForm
          parameterNames={parameterNames}
          onAdd={onAddTestCase}
          draft={draft}
          onDraftChange={onDraftChange}
        />
      )}
    </div>
  );
}

/** What has been typed in the Add Test Case form: 1 string per parameter, plus `__expected`. */
export type TestCaseDraft = Record<string, string>;

/** The form opts out of the page's Run and Submit shortcuts (AC-M7a). */
export const SHORTCUTS_OFF_ATTRIBUTE = "data-shortcuts";

interface AddTestCaseFormProps {
  parameterNames: string[];
  onAdd: (testCase: CustomTestCase) => void;
  draft?: TestCaseDraft;
  onDraftChange?: (draft: TestCaseDraft) => void;
}

const EXPECTED_KEY = "__expected";

function AddTestCaseForm({ parameterNames, onAdd, draft, onDraftChange }: AddTestCaseFormProps) {
  const [localValues, setLocalValues] = useState<TestCaseDraft>({});
  const controlled = draft !== undefined && onDraftChange !== undefined;
  const values = controlled ? draft : localValues;
  const [validationError, setValidationError] = useState<{
    field: string;
    message: string;
  } | null>(null);
  const fieldRefs = useRef(new Map<string, HTMLInputElement>());
  const errorId = useId();
  const parameterKey = parameterNames.join("\u0000");

  // A form that owns its values starts over for a problem with other parameters. When the page
  // owns them, it decides when they clear (on a new problem, not on a resent one).
  // biome-ignore lint/correctness/useExhaustiveDependencies: parameterKey stands for the names' content.
  useEffect(() => {
    if (!controlled) setLocalValues({});
    setValidationError(null);
  }, [parameterKey]);

  // AC-L42: the field that failed takes focus once its error shows.
  useEffect(() => {
    if (validationError) fieldRefs.current.get(validationError.field)?.focus();
  }, [validationError]);

  function setValues(next: TestCaseDraft) {
    if (controlled) onDraftChange(next);
    else setLocalValues(next);
  }

  function handleValueChange(name: string, value: string) {
    setValidationError(null);
    setValues({ ...values, [name]: value });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const input: Record<string, unknown> = {};
    for (const name of parameterNames) {
      try {
        input[name] = JSON.parse(values[name] ?? "");
      } catch {
        setValidationError({ field: name, message: `${name} must be valid JSON.` });
        return;
      }
    }
    let expectedOutput: unknown;
    try {
      expectedOutput = JSON.parse(values[EXPECTED_KEY] ?? "");
    } catch {
      setValidationError({ field: EXPECTED_KEY, message: "Expected Output must be valid JSON." });
      return;
    }
    onAdd({ input, expectedOutput });
    setValidationError(null);
    setValues({});
  }

  function fieldProps(name: string) {
    const failed = validationError?.field === name;
    return {
      ref: (element: HTMLInputElement | null) => {
        if (element) fieldRefs.current.set(name, element);
        else fieldRefs.current.delete(name);
      },
      "aria-invalid": failed ? (true as const) : undefined,
      "aria-describedby": failed ? errorId : undefined,
    };
  }

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="custom-testcase-form"
      {...{ [SHORTCUTS_OFF_ATTRIBUTE]: "off" }}
      className="mt-6 border-t border-dashed border-[var(--color-border-strong)] pt-4"
    >
      <h2 className="mb-3 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
        Add Test Case
      </h2>
      <div className="space-y-2">
        {parameterNames.map((name) => (
          <div key={name}>
            <label
              htmlFor={`param-${name}`}
              className="block text-xs font-medium text-[var(--color-text-tertiary)]"
            >
              {name}
            </label>
            <input
              id={`param-${name}`}
              type="text"
              data-testid={`custom-input-${name}`}
              className="ui-line-control mt-1 font-mono text-xs"
              value={values[name] ?? ""}
              onChange={(e) => handleValueChange(name, e.target.value)}
              placeholder={`JSON value for ${name}`}
              {...fieldProps(name)}
            />
          </div>
        ))}
        <div>
          <label
            htmlFor="expected-output"
            className="block text-xs font-medium text-[var(--color-text-tertiary)]"
          >
            Expected Output
          </label>
          <input
            id="expected-output"
            type="text"
            data-testid="custom-expected-output"
            className="ui-line-control mt-1 font-mono text-xs"
            value={values[EXPECTED_KEY] ?? ""}
            onChange={(e) => handleValueChange(EXPECTED_KEY, e.target.value)}
            placeholder="JSON expected output"
            {...fieldProps(EXPECTED_KEY)}
          />
        </div>
      </div>
      {validationError && (
        <p id={errorId} className="mt-2 text-xs text-[var(--color-error-text)]" role="alert">
          {validationError.message}
        </p>
      )}
      <button
        type="submit"
        data-testid="add-custom-testcase-button"
        className="ui-flat-button mt-3 px-3 py-1.5 text-xs"
      >
        <Plus size={12} />
        Add
      </button>
    </form>
  );
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  return JSON.stringify(value);
}

function buildKeyedCustomTestCases(testCases: CustomTestCase[]) {
  const seen = new Map<string, number>();

  return testCases.map((testCase) => {
    const baseKey = JSON.stringify({
      input: testCase.input,
      expectedOutput: testCase.expectedOutput,
    });
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);

    return {
      key: count === 0 ? baseKey : `${baseKey}#${count + 1}`,
      testCase,
    };
  });
}
