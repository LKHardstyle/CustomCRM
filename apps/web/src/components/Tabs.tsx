import { useId, useState, type ReactElement, type ReactNode } from "react";

/** Tabs for the parts of a record's page, such as its details and its History. */
export function Tabs({
  tabs,
}: {
  tabs: { label: string; content: () => ReactNode }[];
}): ReactElement {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const current = tabs[selected];

  return (
    <div>
      <div role="tablist" className="tabs">
        {tabs.map((tab, index) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            id={`${id}-tab-${String(index)}`}
            aria-selected={index === selected}
            aria-controls={`${id}-panel`}
            className={index === selected ? "tab selected" : "tab"}
            onClick={() => {
              setSelected(index);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {current === undefined ? null : (
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${String(selected)}`}>
          {current.content()}
        </div>
      )}
    </div>
  );
}
