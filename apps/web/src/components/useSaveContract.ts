import type { Contract, ContractCreate, ContractUpdate } from "@customcrm/shared";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { api } from "../api.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { CONTRACT_CHANGED, invalidate } from "../invalidate.ts";

/** A Contract to enter at the Company, or the edit of one of its Contracts. */
export type ContractSave = { enter: ContractCreate } | { edit: ContractUpdate; id: string };

/**
 * Enters or edits a Contract of any kind at this Company. Once saved, what it changes is fetched
 * again (`CONTRACT_CHANGED`) and `onSaved` runs; a refusal gives its problems by field to
 * `onFieldErrors`.
 */
export function useSaveContract(
  companyId: string,
  { onSaved, onFieldErrors }: { onSaved: () => void; onFieldErrors: (errors: FieldErrors) => void },
): UseMutationResult<Contract, Error, ContractSave> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: ContractSave) =>
      "enter" in change
        ? api.enterContract(companyId, change.enter)
        : api.updateContract(change.id, change.edit),
    onSuccess: async () => {
      await invalidate(queryClient, CONTRACT_CHANGED);
      onSaved();
    },
    onError: (error) => {
      onFieldErrors(toFailure(error).fields);
    },
  });
}
