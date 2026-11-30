import { forwardRef, } from "react";
import { motion } from "motion/react";
import { useT } from "@/shared/i18n";
import { cn } from "@/shared/lib/utils";
import { ArrowUp, AudioLines, Mic, Plus } from "@/ui/icons";
import "./composer-primitives.css";
function AddIcon() {
    return <Plus size={16} strokeWidth={1.75}/>;
}
function MicIcon() {
    return <Mic size={16} strokeWidth={1.75}/>;
}
function RealtimeVoiceIcon() {
    return <AudioLines size={17} strokeWidth={1.75}/>;
}
function SpinnerIcon() {
    return (<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" className="chat-composer-spinner-svg" aria-hidden>
      <circle cx="12" cy="12" r="9" opacity="0.2"/>
      <path d="M21 12a9 9 0 0 0-9-9"/>
    </svg>);
}
function SendIcon() {
    return <ArrowUp size={16} strokeWidth={1.75}/>;
}
export const ComposerAddButton = forwardRef(function ComposerAddButton({ className, children, onClick, disabled, ...props }, ref) {
    const isDisabled = disabled ?? !onClick;
    return (<button ref={ref} type="button" className={cn("chat-composer-icon-button chat-composer-icon-button--add", className)} onClick={onClick} disabled={isDisabled} {...props}>
        {children ?? <AddIcon />}
      </button>);
});
export const ComposerMicButton = forwardRef(function ComposerMicButton({ className, isTranscribing, children, title, ...props }, ref) {
    const t = useT();
    const name = t(isTranscribing ? "app.chat.composer.transcribing" : "app.chat.composer.dictate");
    return (<button ref={ref} type="button" className={cn("chat-composer-icon-button chat-composer-icon-button--mic", isTranscribing && "chat-composer-icon-button--mic-transcribing", className)} title={title ?? name} aria-label={name} aria-busy={Boolean(isTranscribing)} {...props}>
      {children ?? (isTranscribing ? <SpinnerIcon /> : <MicIcon />)}
    </button>);
});
export const ComposerRealtimeVoiceButton = forwardRef(function ComposerRealtimeVoiceButton({ className, active = false, children, title, ...props }, ref) {
    const t = useT();
    const name = t(active ? "app.chat.composer.voiceStop" : "app.chat.composer.voiceStart");
    return (<button ref={ref} type="button" className={cn("chat-composer-icon-button chat-composer-icon-button--realtime-voice", active && "chat-composer-icon-button--realtime-voice-active", className)} title={title ?? name} aria-label={name} aria-pressed={active} {...props}>
      {children ?? <RealtimeVoiceIcon />}
    </button>);
});
export function ComposerSubmitButton({ animated = false, className, children, disabled, ...props }) {
    const t = useT();
    const label = props["aria-label"] ?? t("app.chat.composer.send");
    const sharedClassName = cn("chat-composer-icon-button chat-composer-icon-button--submit", className);
    if (animated) {
        const canSubmit = !disabled;
        return (<motion.button type="submit" className={sharedClassName} disabled={disabled} animate={{
                opacity: canSubmit ? 1 : 0.4,
                scale: canSubmit ? 1 : 0.92,
            }} whileHover={canSubmit ? { opacity: 0.9 } : {}} transition={{ type: "spring", duration: 0.2, bounce: 0 }} {...props} aria-label={label}>
        {children ?? <SendIcon />}
      </motion.button>);
    }
    return (<button type="submit" className={sharedClassName} disabled={disabled} {...props} aria-label={label}>
      {children ?? <SendIcon />}
    </button>);
}
export const ComposerTextarea = forwardRef(function ComposerTextarea({ className, tone = "default", ...props }, ref) {
    return (<textarea ref={ref} className={cn("chat-composer-field chat-composer-textarea", tone === "orb" && "chat-composer-field--orb", className)} {...props}/>);
});
