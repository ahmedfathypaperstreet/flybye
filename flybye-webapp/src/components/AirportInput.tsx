import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { searchAirports, type Airport, type AirportField } from "@/lib/airports";
import { cn } from "@/lib/utils";

interface Props {
  id: string;
  value: AirportField;
  onChange: (value: AirportField) => void;
  placeholder?: string;
}

/** Type a code, city or airport name and pick from the list. */
const AirportInput = ({ id, value, onChange, placeholder }: Props) => {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [results, setResults] = useState<Airport[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const text = value.text.trim();

  useEffect(() => {
    if (!open || !text) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const found = await searchAirports(text);
        if (!current) return;
        setResults(found);
        setFailed(false);
        setActive(0);
        // A full code is a choice in itself, no click needed.
        const exact = found.find((a) => a.iata_code === text.toUpperCase());
        if (exact) onChange({ text: value.text, airport: exact });
      } catch {
        if (current) setFailed(true);
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // Only a new text starts a search; onChange is a new function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, text]);

  const pick = (airport: Airport) => {
    onChange({ text: airport.iata_code, airport });
    setOpen(false);
  };

  const showList = open && !!text && (failed || results !== null);
  const options = failed ? [] : results ?? [];

  return (
    <div className="space-y-1">
      <Popover open={showList} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <Input
            id={id}
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && options[active] ? `${listId}-${active}` : undefined}
            autoComplete="off"
            placeholder={placeholder}
            value={value.text}
            maxLength={60}
            onChange={(e) => {
              onChange({ text: e.target.value, airport: null });
              setResults(null);
              setTouched(false);
              setOpen(true);
            }}
            onBlur={() => {
              setOpen(false);
              setTouched(true);
            }}
            onKeyDown={(e) => {
              if (!showList || options.length === 0) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(options[active]);
              }
            }}
            className="bg-secondary border-border"
          />
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-72 max-w-[calc(100vw-2rem)] p-1"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // Keep the focus in the box, which closes the list when it loses it.
          onMouseDown={(e) => e.preventDefault()}
        >
          <ul id={listId} role="listbox" aria-label="Airports" className="max-h-64 overflow-y-auto">
            {options.map((a, i) => (
              <li
                key={a.iata_code}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onClick={() => pick(a)}
                onMouseEnter={() => setActive(i)}
                className={cn("flex gap-3 rounded-md px-2 py-1.5 text-sm cursor-pointer", i === active && "bg-secondary")}
              >
                <span className="font-semibold w-9 shrink-0">{a.iata_code}</span>
                <span className="min-w-0">
                  <span className="block truncate">{a.city}, {a.country}</span>
                  <span className="block truncate text-xs text-muted-foreground">{a.name}</span>
                </span>
              </li>
            ))}
          </ul>
          {options.length === 0 && (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              {failed ? "Couldn't load airports. Check your connection." : "No airport found."}
            </p>
          )}
        </PopoverContent>
      </Popover>
      {value.airport ? (
        <p className="text-xs text-muted-foreground truncate">{value.airport.city} · {value.airport.name}</p>
      ) : (
        touched && text && <p className="text-xs text-destructive">Pick an airport from the list.</p>
      )}
    </div>
  );
};

export default AirportInput;
