import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Button } from './ui/button';

/** Shows "Elite" only when the service is on and the member is a client or has an introduction to look at. */
export function EliteLink({ token }: { token: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    api.eliteMe(token).then(
      (me) => live && setShow(Boolean(me.client) || me.introductions.length > 0),
      () => live && setShow(false),
    );
    return () => {
      live = false;
    };
  }, [token]);
  if (!show) return null;
  return (
    <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs border-brand-border hover:bg-brand-primary-soft hover:text-brand-primary">
      <Link to="/elite" data-testid="app-elite-link">
        Elite
      </Link>
    </Button>
  );
}
