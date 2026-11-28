import { Dialog } from "./Dialog";

type SendSuccessModalProps = {
  visible: boolean;
  onClose: () => void;
};

export function SendSuccessModal({ visible, onClose }: SendSuccessModalProps) {
  return (
    <Dialog
      visible={visible}
      title="Plan sent"
      body="The pillbox has received the updated tablets and dose times."
      primary={{ label: "OK", onPress: onClose }}
      onClose={onClose}
    />
  );
}
