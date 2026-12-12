import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import TiptapEditor from '../TiptapEditor.vue'

let app: App | undefined
let container: HTMLDivElement

afterEach(() => {
  app?.unmount()
  container?.remove()
})

it('确认后一起保存显示文字和链接地址，支持选区和光标插入', async () => {
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp(() =>
    h(TiptapEditor, {
      modelValue: [{
        type: 'paragraph',
        children: [{ type: 'text', text: '测试', marks: [{ type: 'bold' }] }, { type: 'text', text: '文字' }],
      }],
    }),
  )
  app.mount(container)
  const body = await vi.waitFor(() => {
    const element = container.querySelector<HTMLElement & { editor: Editor }>('.tiptap-body')
    expect(element).not.toBeNull()
    return element!
  })
  const toolbarButton = container.querySelector<HTMLButtonElement>('button[title="链接"]')!
  const openLinkEditor = async () => {
    toolbarButton.click()
    await nextTick()
    const form = document.getElementById(toolbarButton.getAttribute('aria-controls')!)!
    return {
      form,
      text: form.querySelector<HTMLInputElement>('input[id$="-text"]')!,
      href: form.querySelector<HTMLInputElement>('input[id$="-href"]')!,
      confirm: form.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    }
  }
  const fill = (input: HTMLInputElement, value: string) => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  body.editor.commands.setTextSelection({ from: 1, to: 3 })
  let fields = await openLinkEditor()
  expect(fields.text.value).toBe('测试')
  expect(document.activeElement).toBe(fields.text)
  expect(fields.confirm.disabled).toBe(true)
  fill(fields.href, ' https://example.com/news ')
  await nextTick()
  fields.confirm.click()
  await nextTick()
  expect(body.querySelector('a')?.textContent).toBe('测试')
  expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.com/news')
  expect(toolbarButton.getAttribute('aria-expanded')).toBe('false')

  body.editor.commands.setTextSelection(2)
  fields = await openLinkEditor()
  expect(fields.text.value).toBe('测试')
  expect(fields.href.value).toBe('https://example.com/news')
  fill(fields.text, '新标题')
  fill(fields.href, 'https://example.com/updated')
  await nextTick()
  expect(body.querySelector('a')?.textContent).toBe('测试')
  fields.confirm.click()
  await nextTick()
  expect(body.querySelector('a')?.textContent).toBe('新标题')
  expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.com/updated')
  expect(body.querySelector('strong')?.textContent).toBe('新标题')

  body.editor.commands.setTextSelection(2)
  fields = await openLinkEditor()
  const removeButton = Array.from(fields.form.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === '移除链接',
  )!
  removeButton.click()
  await nextTick()
  expect(body.querySelector('a')).toBeNull()
  expect(body.textContent).toBe('新标题文字')

  body.editor.commands.setTextSelection(body.editor.state.doc.content.size - 1)
  fields = await openLinkEditor()
  expect(fields.text.value).toBe('')
  fill(fields.text, '附加链接')
  await nextTick()
  expect(fields.confirm.disabled).toBe(true)
  fill(fields.href, 'https://example.com/extra')
  await nextTick()
  fields.confirm.click()
  await nextTick()
  expect(body.querySelector('a')?.textContent).toBe('附加链接')
  expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.com/extra')
  expect(body.textContent).toBe('新标题文字附加链接')
})
