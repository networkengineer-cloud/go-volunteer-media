import { listTimeZones } from '../../../../utils/shelterTime';

const US = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu',
];

// "Central time (Chicago)"
export function timeZoneLabel(timeZone: string): string {
  const city = timeZone.split('/').pop()!.replace(/_/g, ' ');
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date())
      .find(({ type }) => type === 'timeZoneName')!.value;
    return `${name.replace(/ Time$/, ' time').replace(/ Standard time$/, ' standard time')} (${city})`;
  } catch {
    return timeZone;
  }
}

// Those of the US first. The one that is saved is there even when this browser doesn't know it.
export function timeZoneChoices(saved: string): { title: string; zones: [string, string][] }[] {
  const all = listTimeZones();
  const labelled = (zones: string[]) => zones.map((zone): [string, string] => [zone, timeZoneLabel(zone)]);
  const others = all.filter((zone) => !US.includes(zone));
  if (!US.includes(saved) && !others.includes(saved)) others.push(saved);
  return [
    { title: 'United States', zones: labelled(US) },
    { title: 'Everywhere else', zones: labelled(others).sort(([, a], [, b]) => a.localeCompare(b)) },
  ];
}
