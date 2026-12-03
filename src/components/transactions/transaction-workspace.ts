"use client";
import { createContext, useContext } from "react";
export const TransactionWorkspace = createContext({ revision: 0, openEntry: () => {} });
export const useTransactionWorkspace = () => useContext(TransactionWorkspace);
