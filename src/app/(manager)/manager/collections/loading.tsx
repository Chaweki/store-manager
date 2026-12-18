import { T } from '@/components/manager/i18n/T'
export default function Loading() {
  return <main className="v2-route-loading" role="status" aria-live="polite"><p><T>Chargement des collections…</T></p><noscript><p><T>Le gestionnaire a besoin de JavaScript : activez-le, puis rechargez la page.</T></p></noscript></main>
}
