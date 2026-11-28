import { Dialog } from "./Dialog";

type BluetoothRequiredModalProps = {
  visible: boolean;
  /** "Connect Bluetooth" — navigates to the device list. */
  onConnect: () => void;
  /** "Undo changes" — restores drug quantities to before Edit, exits editing. */
  onRevert: () => void;
  /** Tap-outside / back — hides the popup, keeps editing untouched. */
  onClose: () => void;
};

export function BluetoothRequiredModal({
  visible,
  onConnect,
  onRevert,
  onClose,
}: BluetoothRequiredModalProps) {
  return (
    <Dialog
      visible={visible}
      tone="problem"
      icon="bluetooth-disabled"
      title="Connect the pillbox to save"
      body="The new plan has to be sent to the pillbox. Connect to it, or undo the changes you just made."
      primary={{ label: "Connect pillbox", onPress: onConnect }}
      secondary={{ label: "Undo changes", onPress: onRevert }}
      onClose={onClose}
    />
  );
}
