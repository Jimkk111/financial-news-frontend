<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { useNewsCategoryStore } from '@/stores/newsCategory'

const store = useNewsCategoryStore()

const scrollerRef = ref<HTMLElement | null>(null)

onMounted(() => {
  void store.fetchCategories()
})

const handleCategoryClick = (categoryId: number | null) => {
  store.switchTo(categoryId)
}

// 分类超出可视区时，只横向滚动分类容器。
watch(() => store.activeCategoryId, async () => {
  await nextTick()
  const scroller = scrollerRef.value
  if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return

  const activeTab = scroller.querySelector<HTMLElement>('.nb-tabs__item.is-active')
  if (!activeTab) return

  scroller.scrollTo({
    left: activeTab.offsetLeft + (activeTab.offsetWidth - scroller.clientWidth) / 2,
    behavior: 'smooth',
  })
})
</script>

<template>
  <div class="nb-tabs">
    <div ref="scrollerRef" class="nb-tabs__scroller">
      <button
        v-for="category in store.items"
        :key="category.id ?? 'all'"
        class="nb-tabs__item"
        :class="{ 'is-active': store.activeCategoryId === category.id }"
        @click="handleCategoryClick(category.id)"
      >
        {{ category.name }}
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '../../../styles/variables' as *;
@use '../../../styles/mixins' as *;

.nb-tabs {
  border-bottom: 1px solid var(--nb-border);

  &__scroller {
    position: relative;
    display: flex;
    gap: $sp-1;
    padding: $sp-2 $sp-4;
    overflow-x: auto;
    scrollbar-width: thin;

    @media (width <= #{$layout-width}) {
      @include hide-scrollbar;
    }
  }

  &__item {
    flex-shrink: 0;
    padding: $sp-1 $sp-3;
    font-size: $fs-base;
    line-height: 1.4;
    color: var(--nb-text-secondary);
    white-space: nowrap;
    border-radius: $radius-md;
    transition: background-color $dur-fast $ease, color $dur-fast $ease;

    &:hover {
      background-color: var(--nb-hover);
      color: var(--nb-text);
    }

    &.is-active {
      color: var(--nb-brand);
      font-weight: $fw-medium;
      background-color: var(--nb-brand-subtle);
    }
  }
}
</style>
