import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WORKING_INDICATOR_HANDOFF_MS } from "@/features/chat/working-indicator-state";
import { recordAnonymousCount } from "@/features/anonymous-counts/record-anonymous-count";
import {
  clearOnboardingChatProgress,
  nextOnboardingChatStep,
  ONBOARDING_CHAT_STEPS,
  readOnboardingChatProgress,
  writeOnboardingChatProgress,
  type OnboardingChatAnswer,
  type OnboardingChatProgress,
  type OnboardingChatStep,
} from "./onboarding-chat-flow";
import type { PendingComposerDraft } from "./pending-handoff";

export type OnboardingChatEntry = {
  kind: "assistant";
  id: string;
  step: OnboardingChatStep;
  fresh: boolean;
};

export type OnboardingChatHandoff = {
  composerDraft?: PendingComposerDraft;
};

type UseOnboardingChatArgs = {
  onFinished: (handoff: OnboardingChatHandoff) => void;
};

const TYPING_DELAY_MS = 420;
const TYPING_HOLD_MS = 900;
const EXIT_MS = 320;

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const assistantEntry = (
  step: OnboardingChatStep,
  fresh: boolean,
): OnboardingChatEntry => ({
  kind: "assistant",
  id: `assistant:${step}`,
  step,
  fresh,
});

const buildResumedEntries = (
  progress: OnboardingChatProgress,
  resumed: boolean,
): OnboardingChatEntry[] => {
  const entries: OnboardingChatEntry[] = [];
  for (const step of ONBOARDING_CHAT_STEPS) {
    if (step === progress.step) break;
    if (progress.answers[step]) entries.push(assistantEntry(step, false));
  }
  entries.push(assistantEntry(progress.step, !resumed));
  return entries;
};

export function useOnboardingChat({ onFinished }: UseOnboardingChatArgs) {
  const [progress, setProgress] = useState<OnboardingChatProgress>(
    () => readOnboardingChatProgress() ?? { step: "signin", answers: {} },
  );
  const resumedRef = useRef(readOnboardingChatProgress() !== null);
  const [entries, setEntries] = useState<OnboardingChatEntry[]>(() =>
    buildResumedEntries(progress, resumedRef.current),
  );
  const [typing, setTyping] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [exiting, setExiting] = useState(false);
  const busyRef = useRef(false);
  const finishedRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const steps = ONBOARDING_CHAT_STEPS;

  useEffect(() => {
    recordAnonymousCount({ type: "setup_step", step: progress.step });
  }, [progress.step]);

  const schedule = useCallback((ms: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((other) => other !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(
    () => () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      timersRef.current = [];
    },
    [],
  );

  const finish = useCallback(
    (handoffPayload: OnboardingChatHandoff = {}) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      busyRef.current = true;
      recordAnonymousCount({ type: "setup_step", step: "chat" });
      clearOnboardingChatProgress();
      // An explicit Send hands the draft to chat now; the exit fade is for setup navigation.
      if (handoffPayload.composerDraft?.send) {
        onFinishedRef.current(handoffPayload);
        return;
      }
      setExiting(true);
      schedule(prefersReducedMotion() ? 0 : EXIT_MS, () => {
        onFinishedRef.current(handoffPayload);
      });
    },
    [schedule],
  );

  const answer = useCallback(
    (step: OnboardingChatStep, kind: OnboardingChatAnswer) => {
      if (busyRef.current || finishedRef.current) return;
      if (progress.step !== step) return;
      const next = nextOnboardingChatStep(steps, step);
      const answers = { ...progress.answers, [step]: kind };
      if (!next) {
        finish();
        return;
      }
      const nextProgress: OnboardingChatProgress = { step: next, answers };
      setProgress(nextProgress);
      writeOnboardingChatProgress(nextProgress);

      busyRef.current = true;
      const reveal = () => {
        setHandoff(false);
        setEntries((prev) => [...prev, assistantEntry(next, true)]);
        busyRef.current = false;
      };
      if (prefersReducedMotion()) {
        schedule(120, reveal);
        return;
      }
      schedule(TYPING_DELAY_MS, () => setTyping(true));
      schedule(TYPING_DELAY_MS + TYPING_HOLD_MS, () => {
        setTyping(false);
        setHandoff(true);
      });
      schedule(
        TYPING_DELAY_MS + TYPING_HOLD_MS + WORKING_INDICATOR_HANDOFF_MS,
        reveal,
      );
    },
    [finish, progress, schedule, steps],
  );

  const indicator = useMemo(
    () => ({ active: typing, handoff }),
    [handoff, typing],
  );

  return {
    entries,
    steps,
    currentStep: progress.step,
    answers: progress.answers,
    indicator,
    exiting,
    answer,
    finish,
  };
}
