"use client";

import { Suspense, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { AsciiRenderer, Bounds, Center, OrbitControls, useGLTF } from "@react-three/drei";
import type { Group } from "three";

const MODEL_URL = "/models/gripper.glb";

function GripperModel() {
  const { scene } = useGLTF(MODEL_URL);
  const modelRef = useRef<Group>(null);

  useFrame((state) => {
    if (modelRef.current) modelRef.current.rotation.y = state.clock.getElapsedTime() * 0.4;
  });

  return (
    <group ref={modelRef}>
      <Center>
        <primitive object={scene} />
      </Center>
    </group>
  );
}

export default function GripperScene({ ascii }: { ascii: boolean }) {
  return (
    <Canvas camera={{ position: [4, 3, 4], fov: 35 }}>
      <color attach="background" args={["#05070d"]} />
      {/* 只用內建燈光，不下載外部光照檔，離線也能顯示 */}
      <hemisphereLight args={["#ffffff", "#334155", 2.5]} />
      <directionalLight position={[5, 8, 5]} intensity={3} />
      <directionalLight position={[-6, 3, -4]} intensity={1.5} color="#93c5fd" />

      <Suspense fallback={null}>
        <Bounds fit clip margin={1.2}>
          <GripperModel />
        </Bounds>
      </Suspense>

      <OrbitControls enablePan={false} makeDefault />
      {ascii && <AsciiRenderer fgColor="white" bgColor="transparent" characters=" .:-+*=%@#$MW" invert={false} />}
    </Canvas>
  );
}

useGLTF.preload(MODEL_URL);
