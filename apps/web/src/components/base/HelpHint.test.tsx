// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import HelpHint from './HelpHint'

afterEach(cleanup)

const setUp = () =>
  renderWithProviders(
    <HelpHint
      description='Say where the rows come from.'
      title='Choose the data source'
      videoUrl='https://example.com/step.mp4'
    />,
  )

describe('HelpHint', () => {
  it('shows only the icon until it is hovered', () => {
    setUp()
    expect(screen.getByLabelText('Show help')).toBeTruthy()
    expect(screen.queryByText('Choose the data source')).toBeNull()
  })

  it('shows the title and description on hover', async () => {
    setUp()
    fireEvent.mouseEnter(screen.getByLabelText('Show help').parentElement!)
    expect(await screen.findByText('Choose the data source')).toBeTruthy()
    // The description types itself out.
    await waitFor(
      () =>
        expect(
          document.querySelector('p.leading-6 .invisible')?.textContent,
        ).toBe(''),
      { timeout: 4000 },
    )
    expect(document.body.textContent).toContain('Say where the rows come from.')
    expect(document.querySelector('video')).toBeNull()
  })

  it('keeps the card open after a click until it is closed', async () => {
    setUp()
    fireEvent.click(screen.getByLabelText('Show help'))
    expect(await screen.findByText('Choose the data source')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Close'))
    expect(screen.queryByText('Choose the data source')).toBeNull()
  })

  it('plays the video full screen from the play button', async () => {
    setUp()
    fireEvent.click(screen.getByLabelText('Show help'))
    fireEvent.click(await screen.findByLabelText('Play information video'))
    await waitFor(() =>
      expect(document.querySelector('video')?.getAttribute('src')).toBe(
        'https://example.com/step.mp4',
      ),
    )
  })
})
