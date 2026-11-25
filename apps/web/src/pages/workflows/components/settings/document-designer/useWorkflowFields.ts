import { useQuery } from '@tanstack/react-query'
import { requestApi } from '@/api/requests/requests'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { readFormFields } from './formFields'

export default function useWorkflowFields() {
  const formId = useWorkflowStore((state) => state.form)
  const query = useQuery({
    enabled: !!formId,
    queryKey: ['document-designer', 'form-fields', formId],
    staleTime: 60_000,
    queryFn: async () => {
      const response = await requestApi.getForm(formId as number)
      return readFormFields(response?.formJson)
    },
  })
  return {
    fields: query.data ?? [],
    hasForm: !!formId,
    isLoading: query.isLoading && !!formId,
  }
}
