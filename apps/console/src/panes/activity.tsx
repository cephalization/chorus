import { useQuery } from '@rocicorp/zero/react';
import { Activity } from 'lucide-react';
import { Blank } from '@/components/blank';
import { Timeline } from '@/components/timeline';
import { queries } from '@/zero/queries';

/** Everything the runtime did, newest first. */
export const ActivityPane = () => {
  const [events, result] = useQuery(queries.events({ limit: 300 }));
  if (!events.length) {
    return (
      <Blank
        icon={Activity}
        title={result.type === 'complete' ? 'Nothing has happened yet' : 'Loading activity…'}
        className="h-full"
      />
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      <Timeline events={events} />
    </div>
  );
};
