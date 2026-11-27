<script setup>
import { useRoute } from 'vue-router';
import SectionHeader from '../../components/SectionHeader.vue';

const route = useRoute();
</script>

<template>
  <section class="section">
    <SectionHeader :title="route.meta.title" subtitle="继续使用现有管理表单完成操作。" />
    <a class="badge outline touch" :href="'./legacy.html#' + route.path">打开{{ route.meta.title }}</a>
  </section>
</template>
