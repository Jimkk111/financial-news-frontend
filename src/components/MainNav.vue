<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { Bot, Home, TrendingUp, User } from 'lucide-vue-next'
import { RouterLink } from 'vue-router'

withDefaults(defineProps<{
  activeTab: 'home' | 'market' | 'ai' | 'profile'
  placement?: 'header' | 'bottom'
}>(), { placement: 'bottom' })

const navItems = [
  { id: 'home', label: '首页', to: '/', icon: Home },
  { id: 'market', label: '行情', to: '/market', icon: TrendingUp },
  { id: 'ai', label: 'AI助手', to: '/ai', icon: Bot },
  { id: 'profile', label: '个人', to: '/profile', icon: User },
]
</script>

<template>
  <nav class="nb-main-nav" :class="`nb-main-nav--${placement}`" aria-label="主导航">
    <div class="nb-main-nav__inner">
      <RouterLink
        v-for="item in navItems"
        :key="item.id"
        :to="item.to"
        class="nb-main-nav__item"
        :class="{ 'is-active': activeTab === item.id }"
      >
        <n-icon v-if="placement === 'bottom'" :component="item.icon" :size="22" />
        <span>{{ item.label }}</span>
      </RouterLink>
    </div>
  </nav>
</template>

<style scoped lang="scss">
@use '../styles/variables' as *;
@use '../styles/mixins' as *;

.nb-main-nav {
  &--header {
    display: none;
  }

  &--bottom {
    position: fixed;
    inset-inline: 0;
    bottom: 0;
    z-index: $z-header;
    background-color: var(--nb-surface);
    border-top: 1px solid var(--nb-border);
    padding: $sp-1 $sp-4;
    padding-bottom: calc(#{$sp-1} + env(safe-area-inset-bottom, 0px));
  }

  &__inner {
    display: flex;
    align-items: center;
    justify-content: space-around;
    max-width: 480px;
    margin: 0 auto;
  }

  &__item {
    @include flex(column, center, center, 2px);
    padding: $sp-1 $sp-5;
    color: var(--nb-text-tertiary);
    font-size: 10px;
    line-height: 1.2;
    transition: color $dur-fast $ease;

    &:hover {
      color: var(--nb-text-secondary);
      text-decoration: none;
    }

    &.is-active {
      color: var(--nb-brand);
      font-weight: $fw-medium;
    }
  }

  @media (width > #{$layout-width}) {
    &--bottom {
      display: none;
    }

    &--header {
      display: block;
    }

    &__inner {
      gap: $sp-1;
    }

    &__item {
      padding: $sp-2 $sp-3;
      border-radius: $radius-md;
      font-size: $fs-base;
      font-weight: $fw-medium;
      white-space: nowrap;

      &:hover {
        background-color: var(--nb-hover);
      }

      &.is-active {
        background-color: var(--nb-brand-subtle);
      }
    }
  }
}
</style>
