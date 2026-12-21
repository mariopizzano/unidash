import { useCallback, useState } from 'react';

export type StepErrors = Record<string, string>;

/**
 * Small helper shared by the NPM wizards: tracks the active step, which steps
 * have been validated, and routes validation failures to the first bad step.
 */
export function useWizard(stepsErrors: StepErrors[], onSubmit: () => void): {
  step: number;
  setStep: (step: number) => void;
  currentErrors: StepErrors;
  showErrors: boolean;
  onNext: () => void;
  onBack: () => void;
  onSubmitClick: () => void;
  stepHasVisibleError: (index: number) => boolean;
  hasAnyErrors: boolean;
  submitAttempted: boolean;
} {
  const [step, setStepState] = useState(0);
  const [touchedSteps, setTouchedSteps] = useState<number[]>([]);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const countErrors = (index: number): number => Object.keys(stepsErrors[index] ?? {}).length;
  const firstErrorStep = stepsErrors.findIndex((errors) => Object.keys(errors).length > 0);
  const hasAnyErrors = firstErrorStep >= 0;
  const showErrors = submitAttempted || touchedSteps.includes(step);
  const currentErrors: StepErrors = showErrors ? (stepsErrors[step] ?? {}) : {};

  const setStep = useCallback((next: number) => {
    setStepState(next);
  }, []);

  const onNext = (): void => {
    if (countErrors(step) > 0) {
      setTouchedSteps((prev) => (prev.includes(step) ? prev : [...prev, step]));
      return;
    }
    setStepState((current) => Math.min(current + 1, Math.max(stepsErrors.length - 1, 0)));
  };

  const onBack = (): void => {
    setStepState((current) => Math.max(current - 1, 0));
  };

  const onSubmitClick = (): void => {
    setSubmitAttempted(true);
    if (firstErrorStep >= 0) {
      setStepState(firstErrorStep);
      return;
    }
    onSubmit();
  };

  const stepHasVisibleError = (index: number): boolean =>
    countErrors(index) > 0 && (submitAttempted || touchedSteps.includes(index));

  return {
    step,
    setStep,
    currentErrors,
    showErrors,
    onNext,
    onBack,
    onSubmitClick,
    stepHasVisibleError,
    hasAnyErrors,
    submitAttempted,
  };
}
