import Image from 'next/image'

import { LoginForm } from '@/components/manager/LoginForm'
import { Icon } from '@/components/manager/v2/Icon'
import { T } from '@/components/manager/i18n/T'
import { loginPhotoOf } from './login-photo'

// The sign-in page, designed at 1440, 1024, 768, 390 and 320 px. The photo is the
// storefront's AI-generated demo image; its caption says so at every width.
// Only when the image is on disk (login-photo.ts); otherwise a plain panel.
export default function Login() {
  const photo = loginPhotoOf()
  return <main className="v2-login">
    <figure className="v2-login__photo" aria-hidden={photo ? undefined : true}>
      {photo && <>
        <Image unoptimized loading="eager" fetchPriority="high" src={photo.src} alt="" width={photo.width} height={photo.height} className="v2-login__image" />
        <figcaption className="v2-login__caption"><T m={"{0}Bague Étoile · image de démonstration générée par IA, non validée"} v0={<Icon name="image-square" size={14} />} /></figcaption>
      </>}
    </figure>
    <div className="v2-login__panel">
      <div className="v2-login__column">
        <div className="v2-login__brand"><p className="v2-login__wordmark">Maison Ondaine</p><p className="v2-login__brand-sub"><T>Espace de gestion · démonstration</T></p></div>
        <div className="v2-login__heading"><h1><T>Connexion</T></h1><p><T>Réservé au compte propriétaire de la boutique.</T></p></div>
        <LoginForm />
        <div className="v2-login__notes">
          <p><T m={"{0}Récupération du mot de passe indisponible dans cette démonstration."} v0={<Icon name="lock-simple" size={14} />} /></p>
          <p><T m={"{0}Prototype fictif. Les produits et prix sont des exemples."} v0={<Icon name="flask" size={14} />} /></p>
        </div>
      </div>
    </div>
  </main>
}
