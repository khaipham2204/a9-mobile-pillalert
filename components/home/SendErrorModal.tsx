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
      title="Plan not sent"
      body={`${message ?? ""} The changes are not saved. Keep the phone near the pillbox and try again, or undo the changes.`.trim()}
      primary={{ label: "Try again", onPress: onRetry }}
      secondary={{ label: "Undo changes", onPress: onRevert }}
      onClose={onClose}
    />
  );
}
