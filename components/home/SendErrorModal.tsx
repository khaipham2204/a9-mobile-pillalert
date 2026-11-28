import { Dialog } from "./Dialog";

type SendErrorModalProps = {
  message: string | null;
  /** "Retry" — resends the same plan to the board. */
  onRetry: () => void;
  /** "Undo changes" — restores drug quantities to before Edit, exits editing. */
  onRevert: () => void;
  /** Tap-outside / back — hides the popup, keeps editing untouched. */
  onClose: () => void;
};

export function SendErrorModal({
  message,
  onRetry,
  onRevert,
  onClose,
}: SendErrorModalProps) {
  return (
    <Dialog
      visible={message !== null}
      tone="problem"
      icon="sync-problem"
      title="The plan didn't reach the pillbox"
      body={`${message ?? ""} Your changes aren't saved yet. Keep the phone next to the pillbox and try again, or undo the changes.`.trim()}
      primary={{ label: "Try again", onPress: onRetry }}
      secondary={{ label: "Undo changes", onPress: onRevert }}
      onClose={onClose}
    />
  );
}
