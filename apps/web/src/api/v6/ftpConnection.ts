import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/** What the FTP step's "Create Connection" form collects. The password is stored encrypted by the API. */
export interface FtpConnectionInput {
  host: string
  name: string
  password: string
  port: number
  protocol: string
  username: string
}

/**
 * Saves an SFTP/FTP login as a connector (POST /api/connector, provider FTP). The API encrypts the password; the
 * workflow keeps only the returned connector id, never the password.
 */
export const createFtpConnection = async (input: FtpConnectionInput) => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  try {
    const { data } = await axiosV6.post(
      '/connector',
      {
        configJson: JSON.stringify({
          host: input.host.trim(),
          password: input.password,
          port: input.port,
          protocol: input.protocol,
          username: input.username.trim(),
        }),
        name: input.name.trim(),
        providerCode: 'FTP',
      },
      { headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined },
    )
    const id = String(data?.id ?? data?.Id ?? '')
    if (!id) throw new Error('missing id')
    return { id, name: String(data?.name ?? data?.Name ?? input.name) }
  } catch (error) {
    const body = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(
      getV6ApiErrorMessage(body, 'Could not save the connection.'),
    )
  }
}
