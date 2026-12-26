import React from 'react';
import './AnimalPhoto.css';

// An animal's photo, or the first letter of its name. Its name is always beside it.
const AnimalPhoto: React.FC<{ animal: { name: string; image_url?: string } }> = ({ animal }) =>
  animal.image_url
    ? <img className="nl-animal-photo" src={animal.image_url} alt="" />
    : <span className="nl-animal-photo" aria-hidden="true">{animal.name.charAt(0)}</span>;

export default AnimalPhoto;
