import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  createLicenseKey,
  getLicenseCatalogue,
  type KeyCreated,
  type KeyPreview,
  type KeyRequest,
  type LicenseDeployment,
  type LicenseKeyType,
  previewLicenseKey,
} from '@/api/v6/licenseCenter'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputDate from '@/components/base/inputs/InputDate'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import {
  approvalReasonLabels,
  formatDate,
  formatNumber,
  keyTypeLabels,
  summarizePayload,
} from './helpers'
import IssuedCode from './IssuedCode'

type Form = {
  creditMode: 'FAIR_USAGE' | 'METERED'
  credits: string
  extendDays: string
  features: Record<string, number>
  orderRef: string
  plan: string
  termEnd: null | string
  termStart: null | string
  type: LicenseKeyType
  users: string
}

/** Dropdowns inside a Modal (z 30000) must sit above it. */
const ABOVE_MODAL = 30010

type Props = {
  deployment: LicenseDeployment
  opened: boolean
  onClose: () => void
}

const usesPlan = (t: LicenseKeyType) =>
  t === 'PLAN_ACTIVATION' || t === 'PLAN_UPGRADE' || t === 'RENEWAL'
const num = (s: string) => (s.trim() === '' ? null : Number(s))

/** Generate key: fill in → check (same rules the customer will face) → create → code shown once. */
const GenerateKeyModal = ({ deployment, opened, onClose }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const current = deployment.license
  const defaultType: LicenseKeyType =
    !current || current.plan === 'TRIAL' || current.isLegacy
      ? 'PLAN_ACTIVATION'
      : 'RENEWAL'
  const [form, setForm] = useState<Form>({
    creditMode: 'METERED',
    credits: '',
    extendDays: '7',
    features: {},
    orderRef: '',
    plan:
      defaultType === 'PLAN_ACTIVATION'
        ? 'BUSINESS'
        : (current?.plan ?? 'BUSINESS'),
    termEnd: null,
    termStart: null,
    type: defaultType,
    users: '',
  })
  const [preview, setPreview] = useState<KeyPreview | null>(null)
  const [created, setCreated] = useState<KeyCreated | null>(null)
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }))
    setPreview(null)
  }

  const catalogue = useQuery({
    queryFn: getLicenseCatalogue,
    queryKey: ['license-center', 'catalogue'],
    staleTime: 300_000,
  })
  const plans = (catalogue.data?.plans ?? []).filter(
    (p) => p.planCode !== 'TRIAL',
  )
  const plan = catalogue.data?.plans.find((p) => p.planCode === form.plan)
  const addOnFeatures = (catalogue.data?.features ?? []).filter(
    (f) =>
      (usesPlan(form.type) ? f.allowedPlans.includes(form.plan) : true) &&
      !plan?.features.some((inc) => inc.code === f.featureCode),
  )

  const request = (): KeyRequest => ({
    creditMode: usesPlan(form.type) ? form.creditMode : undefined,
    credits: form.creditMode === 'FAIR_USAGE' ? null : num(form.credits),
    deploymentId: deployment.deploymentId,
    extendDays: form.type === 'TRIAL_EXTENSION' ? num(form.extendDays) : null,
    features: Object.entries(form.features)
      .filter(([, q]) => q > 0)
      .map(([code, qty]) => ({ code, qty })),
    orderRef: form.orderRef.trim() || undefined,
    plan: usesPlan(form.type) ? form.plan : undefined,
    termEnd: form.termEnd,
    termStart: form.termStart,
    type: form.type,
    users: num(form.users),
  })

  const onError = (e: AxiosError) =>
    setPreview({
      approvalReasons: [],
      current: current!,
      errors: [
        {
          code: 'ERR',
          message: getV6ApiErrorMessage(
            e.response?.data,
            t`The key could not be checked.`,
          ),
        },
      ],
      payload: null as never,
    })
  const check = useMutation({
    mutationFn: previewLicenseKey,
    onError,
    onSuccess: setPreview,
  })
  const create = useMutation({
    mutationFn: createLicenseKey,
    onError: (e: AxiosError<{ errors?: KeyPreview['errors'] }>) =>
      e.response?.data?.errors
        ? setPreview((p) => p && { ...p, errors: e.response!.data.errors! })
        : onError(e),
    onSuccess: (r) => {
      setCreated(r)
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
    },
  })

  const typeOptions: Option[] = (catalogue.data?.keyTypes ?? []).map((k) => ({
    id: k,
    name: keyTypeLabels[k] ?? k,
    value: k,
  }))
  const planOptions: Option[] = plans.map((p) => ({
    description: `${p.minUsers}${p.maxUsers ? `–${p.maxUsers}` : '+'} users`,
    id: p.planCode,
    name: p.name,
    value: p.planCode,
  }))
  const close = () => {
    setPreview(null)
    setCreated(null)
    onClose()
  }

  if (created) {
    return (
      <Modal opened={opened} width={500} onClose={close}>
        {created.activationCode ? (
          <IssuedCode
            code={created.activationCode}
            email={created.email}
            keyId={created.key.keyId}
            onClose={close}
          />
        ) : (
          <div className='space-y-4 p-5'>
            <h3 className='text-15 font-semibold text-gray-13'>{t`Key ${created.key.keyId} sent for approval`}</h3>
            <p className='text-13 text-gray-11'>
              {t`Reason:`}{' '}
              {created.approvalReasons
                .map((r) => approvalReasonLabels[r] ?? r)
                .join(', ')}
              .{' '}
              {t`The activation code is created when an approver approves it in Approvals.`}
            </p>
            <div className='flex justify-end'>
              <Button label={t`Done`} onClick={close} />
            </div>
          </div>
        )}
      </Modal>
    )
  }

  return (
    <Modal opened={opened} width={640} onClose={close}>
      <div className='space-y-4 p-5'>
        <div>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Generate key`}</h3>
          <p className='text-12 text-gray-10'>
            {deployment.tenantName} · {deployment.deploymentId} · {t`now`}{' '}
            {current
              ? `${current.plan} ${current.status}, ${current.maxUsers} ${t`users`}${current.termEnd ? `, ${t`ends`} ${formatDate(current.termEnd)}` : ''}${current.isLegacy ? ` (${t`legacy`})` : ''}`
              : t`no license yet`}
          </p>
        </div>

        <div className='grid grid-cols-2 gap-3'>
          <InputSelect
            dropdownZIndex={ABOVE_MODAL}
            label={t`Key type`}
            options={typeOptions}
            value={typeOptions.find((o) => o.value === form.type) ?? null}
            onChange={(o) =>
              o && set({ features: {}, type: o.value as LicenseKeyType })
            }
          />
          <InputText
            label={t`Order reference`}
            placeholder='SO-4471'
            value={form.orderRef}
            onChange={(v) => set({ orderRef: v })}
          />

          {usesPlan(form.type) && (
            <InputSelect
              dropdownZIndex={ABOVE_MODAL}
              label={t`Plan`}
              options={planOptions}
              value={planOptions.find((o) => o.value === form.plan) ?? null}
              onChange={(o) =>
                o && set({ features: {}, plan: String(o.value) })
              }
            />
          )}
          {(usesPlan(form.type) || form.type === 'ADDON_USERS') && (
            <InputNumber
              value={form.users}
              label={
                form.type === 'ADDON_USERS' ? t`Users to add` : t`Named users`
              }
              placeholder={
                plan && usesPlan(form.type) ? String(plan.minUsers) : ''
              }
              onChange={(v) => set({ users: String(v) })}
            />
          )}
          {usesPlan(form.type) && (
            <div className='col-span-2 flex items-center gap-3'>
              <InputSwitch
                checked={form.creditMode === 'FAIR_USAGE'}
                label={t`Fair Usage`}
                onChange={(on: boolean) =>
                  set({ creditMode: on ? 'FAIR_USAGE' : 'METERED' })
                }
              />
              <span className='text-12 text-gray-10'>
                {t`Unlimited credits under the Fair Usage Policy. Always needs approval.`}
              </span>
            </div>
          )}
          {((usesPlan(form.type) && form.creditMode === 'METERED') ||
            form.type === 'ADDON_CREDITS') && (
            <InputNumber
              placeholder={usesPlan(form.type) ? t`Catalogue default` : ''}
              thousandSeparator=','
              value={form.credits}
              label={
                plan?.creditCycle === 'MONTHLY' && usesPlan(form.type)
                  ? t`Credits per month`
                  : t`Credits`
              }
              onChange={(v) => set({ credits: String(v) })}
            />
          )}
          {form.type === 'TRIAL_EXTENSION' && (
            <InputNumber
              label={t`Extend by (days)`}
              value={form.extendDays}
              onChange={(v) => set({ extendDays: String(v) })}
            />
          )}
          {(usesPlan(form.type) || form.type === 'TRIAL_EXTENSION') && (
            <>
              {form.type !== 'TRIAL_EXTENSION' && (
                <InputDate
                  label={t`Term start`}
                  placeholder={t`Default`}
                  popoverProps={{ zIndex: ABOVE_MODAL }}
                  value={form.termStart}
                  onChange={(v) => set({ termStart: v })}
                />
              )}
              <InputDate
                label={t`Term end`}
                placeholder={t`Default`}
                popoverProps={{ zIndex: ABOVE_MODAL }}
                value={form.termEnd}
                onChange={(v) => set({ termEnd: v })}
              />
            </>
          )}
        </div>

        {(usesPlan(form.type) || form.type === 'FEATURE') &&
          addOnFeatures.length > 0 && (
            <div>
              <div className='mb-1 text-12 font-medium text-gray-11'>{t`Add-on features`}</div>
              <div className='grid grid-cols-2 gap-2'>
                {addOnFeatures.map((f) => (
                  <div
                    className='flex items-center justify-between gap-2 rounded border border-gray-3 px-2 py-1'
                    key={f.featureCode}
                  >
                    <InputSwitch
                      checked={(form.features[f.featureCode] ?? 0) > 0}
                      label={f.name}
                      onChange={(on: boolean) =>
                        set({
                          features: {
                            ...form.features,
                            [f.featureCode]: on ? 1 : 0,
                          },
                        })
                      }
                    />
                    {f.qtyType !== 'ONOFF' &&
                      (form.features[f.featureCode] ?? 0) > 0 && (
                        <div className='w-20'>
                          <InputNumber
                            value={form.features[f.featureCode]}
                            onChange={(v) =>
                              set({
                                features: {
                                  ...form.features,
                                  [f.featureCode]: Number(v) || 1,
                                },
                              })
                            }
                          />
                        </div>
                      )}
                  </div>
                ))}
              </div>
            </div>
          )}

        {preview && preview.errors.length > 0 && (
          <Alert
            variant='red'
            text={
              <ul className='list-disc pl-4'>
                {preview.errors.map((e) => (
                  <li key={e.message}>{e.message}</li>
                ))}
              </ul>
            }
          />
        )}
        {preview && preview.errors.length === 0 && (
          <div className='space-y-2 rounded-lg border border-gray-4 p-3 text-13'>
            <div className='font-medium text-gray-13'>
              {summarizePayload(preview.payload)}
            </div>
            {preview.payload.features.length > 0 && (
              <div className='text-12 text-gray-10'>
                {t`Features:`}{' '}
                {preview.payload.features
                  .map((f) => (f.qty > 1 ? `${f.code} ×${f.qty}` : f.code))
                  .join(', ')}
              </div>
            )}
            <div className='text-12 text-gray-10'>
              {t`Grace`} {preview.payload.grace_days} {t`days`} ·{' '}
              {t`can be applied until`}{' '}
              {formatDate(preview.payload.activate_by)}
              {preview.payload.credits?.amount != null &&
                ` · ${formatNumber(preview.payload.credits.amount)} ${t`credits`}`}
            </div>
            {preview.approvalReasons.length > 0 ? (
              <div className='flex flex-wrap items-center gap-1'>
                <span className='text-12 text-gray-11'>{t`Needs approval:`}</span>
                {preview.approvalReasons.map((r) => (
                  <Badge
                    color='orange'
                    key={r}
                    label={approvalReasonLabels[r] ?? r}
                  />
                ))}
              </div>
            ) : (
              <Badge
                color='green'
                label={t`No approval needed: signed at once`}
              />
            )}
          </div>
        )}

        <div className='flex justify-end gap-2'>
          <Button label={t`Cancel`} variant='outline' onClick={close} />
          {preview && preview.errors.length === 0 ? (
            <Button
              loading={create.isPending}
              label={
                preview.approvalReasons.length
                  ? t`Send for approval`
                  : t`Generate key`
              }
              onClick={() => create.mutate(request())}
            />
          ) : (
            <Button
              label={t`Check`}
              loading={check.isPending}
              onClick={() => check.mutate(request())}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

GenerateKeyModal.displayName = 'GenerateKeyModal'
export default GenerateKeyModal
