"""Render a one-second turntable shot using Blender's factory scene."""
import math
import os
import sys
import time

import bpy

start = time.monotonic()
shot = sys.argv[-1]
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 4
scene.cycles.use_denoising = False
scene.render.resolution_x = 384
scene.render.resolution_y = 216
scene.render.resolution_percentage = 100
scene.render.fps = 12
scene.frame_start = 1
scene.frame_end = 12
scene.render.image_settings.file_format = "FFMPEG"
scene.render.ffmpeg.format = "WEBM"
scene.render.ffmpeg.codec = "WEBM"
scene.render.use_file_extension = False
scene.render.filepath = os.path.abspath(shot + ".webm")

cube = bpy.data.objects["Cube"]
paint = bpy.data.materials.new("Paint")
paint.diffuse_color = (0.02, 0.45, 1, 1) if shot == "blue" else (1, 0.2, 0.025, 1)
cube.active_material = paint
bevel = cube.modifiers.new("Rounded edges", "BEVEL")
bevel.width = 0.14
bevel.segments = 5
cube.keyframe_insert(data_path="rotation_euler", frame=1)
cube.rotation_euler.z = math.pi / 2
cube.keyframe_insert(data_path="rotation_euler", frame=12)
bpy.ops.mesh.primitive_plane_add(size=100, location=(0, 0, -1))
scene.camera.data.lens = 72 if shot == "close" else 46
bpy.data.objects["Light"].data.energy = 1800
bpy.ops.render.render(animation=True)
print(f"Blender {bpy.app.version_string} {shot} {time.monotonic() - start:.2f}s")
