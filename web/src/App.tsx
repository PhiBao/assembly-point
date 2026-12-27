import { BrowserRouter, Route, Routes } from "react-router-dom";
import "./styles/app.css";
import { Landing } from "./pages/Landing";
import { Cabinet } from "./pages/Cabinet";
import { DrillRun } from "./pages/DrillRun";
import { People } from "./pages/People";
import { Vault } from "./pages/Vault";
import { Ask } from "./pages/Ask";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/house" element={<Cabinet />} />
        <Route path="/people" element={<People />} />
        <Route path="/vault" element={<Vault />} />
        <Route path="/ask" element={<Ask />} />
        <Route path="/drills/:key" element={<DrillRun />} />
        <Route path="*" element={<Landing />} />
      </Routes>
    </BrowserRouter>
  );
}
