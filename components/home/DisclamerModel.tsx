import { Text } from "@/components/ui/text";
import { Modal, Pressable, ScrollView, View } from "react-native";

interface DisclaimerModalProps {
  visible: boolean;
  onAgree: () => void;
}

export function DisclaimerModal({ visible, onAgree }: DisclaimerModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
    >
      <View className="flex-1 items-center justify-center bg-black/45 px-5">
        <View className="w-full max-w-md overflow-hidden rounded-lg bg-white">
          {/* Header */}
          <View className="border-b border-rule px-5 py-4">
            <Text className="text-[18px] font-strong text-ink">Medical disclaimer</Text>
          </View>

          {/* Content */}
          <ScrollView className="max-h-[65vh] px-5 py-5">
            <Text className="text-[15px] leading-6 text-ink-2">
              The information provided by Pill Alert (&quot;We&quot;,
              &quot;Us&quot;, or &quot;Our&quot;) on our mobile application is
              for general information purposes only. All information on our
              mobile application is provided in good faith, however we make no
              representation or warranty of any kind, express or implied,
              regarding the accuracy, adequacy, validity, reliability,
              availability, or completeness of any information on our mobile
              application.
              {"\n\n"}
              UNDER NO CIRCUMSTANCE SHALL WE HAVE ANY LIABILITY TO YOU FOR ANY
              LOSS OR DAMAGE OF ANY KIND INCURRED AS A RESULT OF THE USE OF OUR
              MOBILE APPLICATION OR ANY RELIANCE ON ANY INFORMATION PROVIDED ON
              OUR MOBILE APPLICATION.
              {"\n\n"}
              YOUR USE OF OUR MOBILE APPLICATION AND YOUR RELIANCE ON ANY
              INFORMATION ON OUR APPLICATION IS SOLELY AT YOUR OWN RISK.
            </Text>
          </ScrollView>

          {/* Footer */}
          <View className="border-t border-rule px-5 py-4">
            <Pressable
              onPress={onAgree}
              className="self-stretch rounded-md bg-brand h-11 items-center justify-center"
            >
              <Text className="font-strong text-white text-[15px]">I agree</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
