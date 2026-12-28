import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import formApi from '@/api/form/form'
import { getFormAccess } from '@/api/v6/formAccess'
import LargerScreenNotice from '@/components/common/LargerScreenNotice'
import { isSlaForm } from '@/pages/forms/utils/slaForm'
import {
  readFormRoundTrip,
  saveFormRoundTrip,
} from '@/pages/workflows/utils/formRoundTrip'
import Build from './components/build/Build'
import LivePreview from './components/build/components/preview/LivePreview'
import FormBuilderSkeleton from './components/common/FormBuilderSkeleton'
import Header from './components/common/Header'
import { useFormStore } from './store/formStore'

const FormBuilderPage = () => {
  const { formId } = useParams({ strict: false }) as any
  const navigate = useNavigate()
  const { loadForm, resetForm } = useFormStore()
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    let cancelled = false

    const fetchForm = async () => {
      let leaving = false
      if (!formId || formId === 'new') {
        // No formId or new form: the caller (e.g. FormsPage's "New Form"/AI builder flow)
        // is responsible for resetting or pre-loading the store before
        // navigating here, so just render whatever is already in it.
        setIsLoading(false)
        return
      }
      setIsLoading(true)
      resetForm()
      try {
        const [{ data, error }, canEditForm] = await Promise.all([
          formApi.getFormDataById(formId),
          // Master forms: only the creator and Coordinators may edit. If the
          // check itself fails, leave it to the API to refuse the save.
          getFormAccess(formId).then(
            (access) => access.canEditForm,
            () => true,
          ),
        ])
        if (!cancelled && data && !error) {
          // SLA forms have fixed fields and are not editable, and Editable Users /
          // View Only users of a Master form can't edit it: even a direct link
          // goes to their entries.
          if (isSlaForm(data) || !canEditForm) {
            leaving = true
            void navigate({
              params: { formId },
              replace: true,
              to: '/forms/$formId/entries',
            })
            return
          }
          loadForm(data)
        }
      } catch (err) {
        console.error('Failed to fetch form:', err)
      } finally {
        if (!cancelled && !leaving) setIsLoading(false)
      }
    }

    fetchForm()

    return () => {
      cancelled = true
    }
  }, [formId, loadForm, navigate, resetForm])

  // Left for somewhere other than the form builder or back: forget the way back to the workflow.
  useEffect(
    () => () => {
      setTimeout(() => {
        const trip = readFormRoundTrip()
        const leftBuilder = !window.location.pathname.includes('/form-builder')
        if (trip && !trip.returning && leftBuilder) saveFormRoundTrip(null)
      })
    },
    [],
  )

  if (isLoading) {
    return <FormBuilderSkeleton />
  }

  return (
    <div className='relative flex h-dvh flex-col overflow-hidden'>
      <LargerScreenNotice />
      <Header />
      <div className='flex flex-1 overflow-hidden'>
        <div className='flex-1 overflow-auto'>
          <Build />
        </div>
      </div>

      <LivePreview />
    </div>
  )
}

FormBuilderPage.displayName = 'FormBuilderPage'
export default FormBuilderPage
