import { useRef, useState } from 'react';
import {
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter,
  AlertDialogHeader, AlertDialogOverlay, Button, HStack, Text, VStack, useToast,
} from '@chakra-ui/react';
import { previewCarryoverReset, confirmCarryoverReset, getApiErrorMessage } from '../../backendApi';
import { dateText, money } from './FundTable';

export default function CarryoverReset({ fundId, disabled, onChanged }) {
  const cancel = useRef(null);
  const toast = useToast();
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const review = async () => {
    setBusy(true);
    try {
      setPreview(await previewCarryoverReset(fundId));
    } catch (error) {
      toast({ status: 'error', title: getApiErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await confirmCarryoverReset(preview);
      toast({ status: 'success', title: money(preview.releasedCents) + ' returned to Available to Spend' });
      await onChanged();
    } catch (error) {
      toast({ status: 'error', title: getApiErrorMessage(error) });
    } finally {
      setPreview(null);
      setBusy(false);
    }
  };
  return <>
    <Button size="sm" variant="outline" isDisabled={disabled} isLoading={busy && !preview} onClick={review}>
      Reset carryover
    </Button>
    {preview && <AlertDialog isOpen leastDestructiveRef={cancel} onClose={() => !busy && setPreview(null)}>
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader>Reset carryover for {preview.name}?</AlertDialogHeader>
          <AlertDialogBody>
            <Text>Period beginning {dateText(preview.periodStart)} · This fund only</Text>
            <VStack align="stretch" my={4}>
              {[
                ['Reserved now', preview.beforeCents],
                ['Current allocation', preview.allocationCents],
                ['Reserved after reset', preview.afterCents],
                ['Returned to Available to Spend', preview.releasedCents],
              ].map(([label, cents]) => <HStack key={label} justify="space-between">
                <Text>{label}</Text><Text fontWeight="bold">{money(cents)}</Text>
              </HStack>)}
            </VStack>
            <Text>This permanent register entry clears the carry into this period, even after earlier purchases change.
              Your allocation, spending, bank balance and future rollover settings stay unchanged.</Text>
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={cancel} isDisabled={busy} onClick={() => setPreview(null)}>Cancel</Button>
            <Button ml={3} colorScheme="red" isLoading={busy} onClick={confirm}>Release {money(preview.releasedCents)}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>}
  </>;
}
