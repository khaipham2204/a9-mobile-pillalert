import { Dialog } from "./Dialog";

type SendSuccessModalProps = {
  visible: boolean;
  onClose: () => void;
};

export function SendSuccessModal({ visible, onClose }: SendSuccessModalProps) {
  return (
    <Dialog
      visible={visible}
      tone="success"
      icon="check"
      title="Plan sent to the pillbox"
      body="The pillbox now has the new tablets and dose times."
      primary={{ label: "OK", onPress: onClose }}
      onClose={onClose}
    />
  );
}
