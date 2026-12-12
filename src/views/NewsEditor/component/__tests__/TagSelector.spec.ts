import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { getTags } from '@/api/news'
import TagSelector from '../TagSelector.vue'

vi.mock('@/api/news', () => ({ getTags: vi.fn() }))

let app: App

afterEach(() => {
  app.unmount()
  document.body.replaceChildren()
})

it('搜索、收起或展开时保留已选标签，并可继续添加或移除', async () => {
  vi.mocked(getTags).mockResolvedValue([
    { id: 1, name: '市场' },
    { id: 2, name: 'AI 芯片' },
    { id: 3, name: '央行' },
  ])
  const selected = ref([1])
  const container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp(() =>
    h(TagSelector, {
      modelValue: selected.value,
      'onUpdate:modelValue': (tags) => { selected.value = tags },
    }),
  )
  app.mount(container)
  await Promise.resolve()
  await nextTick()

  const toggle = container.querySelector<HTMLButtonElement>('button[aria-controls]')!
  const options = document.getElementById(toggle.getAttribute('aria-controls')!)!
  const search = container.querySelector<HTMLInputElement>('input[aria-label="搜索标签"]')!
  const setSearch = async (value: string) => {
    search.value = value
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }

  expect(search.compareDocumentPosition(toggle)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(toggle.parentElement).toBe(options.parentElement)
  expect(toggle.nextElementSibling).toBe(options)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(options.textContent).toContain('央行')
  await setSearch('  ai  ')
  expect(options.textContent).toContain('AI 芯片')
  expect(options.textContent).not.toContain('央行')

  toggle.click()
  await nextTick()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(options.style.display).toBe('none')
  expect(container.querySelector('.is-selected')?.textContent).toContain('市场')

  toggle.click()
  await nextTick()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(search.value).toBe('  ai  ')
  options.querySelector<HTMLButtonElement>('.tag-selector__chip')!.click()
  await nextTick()
  expect(selected.value).toEqual([1, 2])
  expect(options.querySelector('[role="status"]')?.textContent).toContain('没有匹配的标签')

  toggle.click()
  await nextTick()
  await setSearch('')
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(options.style.display).not.toBe('none')
  expect(options.textContent).toContain('央行')
  container.querySelector<HTMLButtonElement>('[aria-label="移除标签 AI 芯片"]')!.click()
  await nextTick()
  expect(selected.value).toEqual([1])
  expect(options.textContent).toContain('AI 芯片')
})
