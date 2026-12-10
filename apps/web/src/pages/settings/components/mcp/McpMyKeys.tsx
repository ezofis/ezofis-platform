import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  MCP_KEY_MAX_DAYS,
  mcpApi,
  mcpKeys,
  type McpKeyScope,
  toMcpError,
} from '@/api/v6/mcp'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import showToast from '@/components/base/toast/showToast'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import copyText from './copyText'
import { McpActionTd, McpActionTh } from './McpActionCell'
import { MCP_KEY_ENV, type McpClient } from './mcpModel'
import McpRevokeButton from './McpRevokeButton'
import McpSection from './McpSection'
import McpSetupSnippets from './McpSetupSnippets'
import useMcpLabels from './useMcpLabels'

const DAYS = [7, 30, MCP_KEY_MAX_DAYS]

/**
 * "My MCP keys" (design 4.1): make, list and revoke your own MCP keys, with
 * setup for each coding assistant. A new key is shown once: it lives only in
 * this component's state until "Done", and is never cached, stored or logged.
 */
export default function McpMyKeys({
  assistant,
  bare,
}: {
  /** The assistant picked in the steps above; shows its setup only. */
  assistant?: McpClient
  /** Inside a numbered step: no card of its own and a smaller heading. */
  bare?: boolean
} = {}) {
  const { t } = useLingui()
  // Trial ended (view only): Create key shows, disabled.
  const viewOnly = useIsViewOnly()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const keys = useQuery({
    queryFn: mcpApi.listMyKeys,
    queryKey: mcpKeys.myKeys,
    retry: false,
  })

  const scopes: { id: McpKeyScope; name: string }[] = [
    { id: 'mcp-read', name: t`Read only (recommended)` },
    { id: 'mcp', name: t`Read and write` },
  ]
  const days = DAYS.map((d) => ({ id: String(d), name: t`${d} days` }))

  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState('')
  const [scope, setScope] = useState(scopes[0])
  const [expiry, setExpiry] = useState(days[1])
  const [pending, setPending] = useState(false)
  const [createError, setCreateError] = useState('')
  /** The new key, shown once. Never put in the query cache or storage. */
  const [newKey, setNewKey] = useState<null | { name: string; value: string }>(
    null,
  )

  const resetForm = () => {
    setName('')
    setNameError('')
    setCreateError('')
    setScope(scopes[0])
    setExpiry(days[1])
  }

  // A plain call, not useMutation: the mutation cache would keep the secret.
  const create = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t`Give the key a name, so you can tell your keys apart.`)
      return
    }
    setNameError('')
    setCreateError('')
    setPending(true)
    try {
      const { apiKey } = await mcpApi.createMyKey({
        daysValid: Number(expiry.id),
        name: trimmed,
        scope: scope.id,
      })
      setNewKey({ name: trimmed, value: apiKey })
      setCreating(false)
      resetForm()
      void client.invalidateQueries({ queryKey: mcpKeys.myKeys })
      void client.invalidateQueries({ queryKey: mcpKeys.orgKeys })
    } catch (e) {
      const err = toMcpError(e)
      setCreateError(
        labels.error(
          err.code,
          err.serverMessage || t`The key could not be created. Try again.`,
        ),
      )
    } finally {
      setPending(false)
    }
  }

  const revoke = useMutation({
    mutationFn: (id: string) => mcpApi.revokeMyKey(id),
    onError: (e) => {
      const err = toMcpError(e)
      showToast({
        message: labels.error(
          err.code,
          err.serverMessage || t`The key could not be revoked. Try again.`,
        ),
        variant: 'error',
      })
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: mcpKeys.myKeys })
      void client.invalidateQueries({ queryKey: mcpKeys.orgKeys })
      showToast({
        message: t`Key revoked. It stops working within a minute.`,
        variant: 'success',
      })
    },
  })

  const rows = keys.data ?? []
  const newKeyName = newKey?.name ?? ''

  const intro = t`A key lets a coding assistant use EZOFIS as you, in this organization, with your permissions. Make one key per assistant or computer.`
  const createButton = !creating ? (
    <Button
      data-testid='mcp-create-show'
      data-view-only={viewOnly || undefined}
      disabled={viewOnly}
      label={t`Create key`}
      size='sm'
      onClick={() => setCreating(true)}
    />
  ) : undefined

  const body = (
    <>
      {newKey ? (
        <div
          className='space-y-2 rounded-xl border border-green-6 bg-green-2 p-3'
          data-testid='mcp-new-key'
          role='status'
        >
          <p className='text-13 font-semibold text-green-11'>
            {t`Your new MCP key: ${newKeyName}`}
          </p>
          <p className='text-12 text-green-11'>
            {t`Copy it now and put it in the ${MCP_KEY_ENV} environment variable. You will not see it again. If you lose it, revoke it and make a new one.`}
          </p>
          <div className='flex items-center gap-2'>
            <code
              className='min-w-0 flex-1 truncate rounded-lg border border-green-6 bg-surface px-3 py-2 font-mono text-12 text-gray-12'
              data-testid='mcp-new-key-value'
            >
              {newKey.value}
            </code>
            <Button
              color='gray'
              label={t`Copy key`}
              size='sm'
              variant='outline'
              onClick={() =>
                void copyText(
                  newKey.value,
                  t`Key copied.`,
                  t`Copy did not work. Select the key and copy it.`,
                )
              }
            />
            <Button
              data-testid='mcp-new-key-done'
              label={t`Done`}
              size='sm'
              onClick={() => setNewKey(null)}
            />
          </div>
        </div>
      ) : null}

      {creating ? (
        <form
          className='space-y-3 rounded-xl border border-gray-3 bg-gray-2 p-3'
          data-testid='mcp-create-form'
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <InputText
            error={nameError}
            label={t`Name`}
            placeholder={t`For example: Claude Code on my laptop`}
            value={name}
            required
            onChange={setName}
          />
          <InputSegmentedControl
            label={t`Access`}
            options={scopes}
            value={scope}
            onChange={(o) =>
              setScope(scopes.find((s) => s.id === o.id) ?? scopes[0])
            }
          />
          {scope.id === 'mcp' ? (
            <p className='text-12 text-orange-11'>
              {t`With read and write, your assistant can change things in EZOFIS. Irreversible actions still ask you to confirm.`}
            </p>
          ) : null}
          <InputSegmentedControl
            label={t`Expires after`}
            options={days}
            value={expiry}
            onChange={(o) =>
              setExpiry(days.find((d) => d.id === o.id) ?? days[1])
            }
          />
          {createError ? (
            <p
              className='text-12 text-red-11'
              data-testid='mcp-create-error'
              role='alert'
            >
              {createError}
            </p>
          ) : null}
          <div className='flex justify-end gap-2'>
            <Button
              color='gray'
              label={t`Cancel`}
              size='sm'
              type='button'
              variant='outline'
              onClick={() => {
                setCreating(false)
                resetForm()
              }}
            />
            <Button
              data-testid='mcp-create-submit'
              label={t`Create key`}
              loading={pending}
              size='sm'
              type='submit'
            />
          </div>
        </form>
      ) : null}

      {keys.isLoading ? (
        <Skeleton className='h-24' />
      ) : keys.isError ? (
        <div className='flex items-center gap-2 text-12 text-gray-11'>
          <span>{t`Could not load your keys.`}</span>
          <Button
            color='gray'
            label={t`Try again`}
            size='xs'
            variant='outline'
            onClick={() => void keys.refetch()}
          />
        </div>
      ) : rows.length === 0 ? (
        <p className='text-12 text-gray-10'>{t`You have no MCP keys yet.`}</p>
      ) : (
        <div className='overflow-x-auto rounded-xl border border-gray-4'>
          <Table data-testid='mcp-my-keys'>
            <thead>
              <tr>
                <Th>{t`Name`}</Th>
                <Th>{t`Key`}</Th>
                <Th>{t`Access`}</Th>
                <Th>{t`Created`}</Th>
                <Th>{t`Last used`}</Th>
                <Th>{t`Expires`}</Th>
                <McpActionTh />
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => (
                <tr key={k.id}>
                  <Td>{k.name}</Td>
                  <Td className='whitespace-nowrap'>{k.hint}</Td>
                  <Td>{labels.scope(k.scope)}</Td>
                  <Td className='whitespace-nowrap'>
                    {labels.date(k.createdAt)}
                  </Td>
                  <Td className='whitespace-nowrap'>
                    {labels.date(k.lastUsedAt)}
                  </Td>
                  <Td>
                    {k.isExpired ? (
                      <Badge color='red' label={t`Expired`} />
                    ) : (
                      labels.date(k.expiresAt)
                    )}
                  </Td>
                  <McpActionTd>
                    <McpRevokeButton
                      busy={revoke.isPending}
                      question={t`Revoke this key?`}
                      testId={`mcp-my-revoke-${k.id}`}
                      onConfirm={() => revoke.mutate(k.id)}
                    />
                  </McpActionTd>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      <McpSetupSnippets client={assistant} />
    </>
  )

  return bare ? (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div className='min-w-0'>
          <h3 className='text-13 leading-5 font-semibold text-gray-12'>{t`Create a key`}</h3>
          <p className='text-12 text-gray-10'>{intro}</p>
        </div>
        {createButton}
      </div>
      {body}
    </div>
  ) : (
    <McpSection
      actions={createButton}
      description={intro}
      title={t`My MCP keys`}
    >
      {body}
    </McpSection>
  )
}
