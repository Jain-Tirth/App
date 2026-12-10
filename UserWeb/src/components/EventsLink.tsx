import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Button } from './ui/button';

/** Shows "Live events" only while the feature is on and an event is coming up. */
export function EventsLink({ token }: { token: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    api.liveEvents(token).then(
      (res) => live && setShow(res.enabled && res.items.length > 0),
      () => live && setShow(false),
    );
    return () => {
      live = false;
    };
  }, [token]);
  if (!show) return null;
  return (
    <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs border-brand-border hover:bg-brand-primary-soft hover:text-brand-primary">
      <Link to="/events" data-testid="app-events-link">
        Live events
      </Link>
    </Button>
  );
}
