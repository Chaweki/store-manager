import Image from 'next/image'

import type { PieceView } from './catalogue-data'

/** Pieces as cards: the primary photo, the name and the price, each a link to the piece's page. */
export function PieceGrid({ pieces, label }: { pieces: readonly PieceView[]; label?: string }) {
  return <ul className="cat-grid" aria-label={label}>
    {pieces.map((piece) => <li key={piece.id} className="cat-card">
      <a className="cat-card__link" href={piece.href}>
        <span className="cat-card__media"><Image src={piece.media.file} alt="" width={piece.media.width} height={piece.media.height} sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw" /></span>
        <span className="cat-card__name">{piece.name}</span>
        <span className="cat-card__price"><bdi>{piece.price}</bdi></span>
      </a>
    </li>)}
  </ul>
}
