'use client'
import { T } from '@/components/manager/i18n/T'

export default function ManagerError({ reset }: { reset: () => void }) {
  return <main className="manager-route-error" role="alert"><h1><T>Espace de gestion indisponible</T></h1><p><T>Le chargement a échoué. Aucun changement n’a été effectué.</T></p><button className="manager-button secondary" type="button" onClick={reset}><T>Réessayer</T></button></main>
}
