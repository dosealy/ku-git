import {create} from 'zustand';
import type {Model} from 'flexlayout-react';

interface LayoutState {
    model: Model | null;
    setModel: (m: Model) => void;
}

// Holds a reference to the flexlayout Model instance so components outside
// the Layout tree (Toolbar, MenuBar) can drive tab selection imperatively.
export const useLayoutStore = create<LayoutState>((set) => ({
    model: null,
    setModel: (model) => set({model}),
}));
