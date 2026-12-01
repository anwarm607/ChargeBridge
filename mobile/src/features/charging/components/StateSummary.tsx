import { Text } from 'react-native';
import { Pill } from '../../../components/primitives';
import { typography } from '../../../components/typography';
import { stateInfo } from '../stateInfo';
import type { SessionState } from '../../../types';

/** The state pill and its guidance, shown as "last known" when the link cannot be trusted. */
export function StateSummary({
  state,
  linkUsable,
  hintTestID,
}: {
  state: SessionState;
  linkUsable: boolean;
  hintTestID?: string;
}) {
  const info = stateInfo(state);
  return (
    <>
      <Pill label={linkUsable ? info.label : `Last known: ${info.label}`} tone={linkUsable ? info.tone : 'warn'} />
      <Text style={typography.hint} testID={hintTestID}>
        {info.hint}
      </Text>
    </>
  );
}
