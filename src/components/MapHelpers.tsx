import React, { useEffect, useRef } from 'react';
import { useMap, useMapEvents } from 'react-leaflet';

export const MapAutoCenter = ({
  bounds,
  padding = [20, 20],
}: {
  bounds: [[number, number], [number, number]];
  padding?: [number, number];
}) => {
  const map = useMap();
  const lastKeyRef = useRef<string>('');

  useEffect(() => {
    if (!bounds) return;
    const key = `${bounds[0][0].toFixed(5)},${bounds[0][1].toFixed(5)}:${bounds[1][0].toFixed(5)},${bounds[1][1].toFixed(5)}`;
    if (lastKeyRef.current === key) return;
    lastKeyRef.current = key;

    map.invalidateSize({ animate: false });
    map.fitBounds(bounds, { padding });
  }, [bounds, padding, map]);

  return null;
};

export const MapResizeSync = () => {
  const map = useMap();

  useEffect(() => {
    const triggerInvalidate = () => {
      map.invalidateSize({ animate: false });
    };

    triggerInvalidate();
    const timer1 = window.setTimeout(triggerInvalidate, 120);
    const timer2 = window.setTimeout(triggerInvalidate, 400);

    const container = map.getContainer();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      observer = new ResizeObserver(() => {
        triggerInvalidate();
      });
      observer.observe(container);
    }

    return () => {
      window.clearTimeout(timer1);
      window.clearTimeout(timer2);
      observer?.disconnect();
    };
  }, [map]);

  return null;
};

export const MapClickHandler = ({ onMapClick }: { onMapClick: (lat: number, lon: number) => void }) => {
  useMapEvents({
    click: (e) => {
      onMapClick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
};
