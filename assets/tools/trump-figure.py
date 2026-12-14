"""Sculpt and export a pair of static Agent Office portrait figures with Blender 4.5.

blender -b --factory-startup --python-exit-code 1 -P assets/tools/trump-figure.py -- RAW
Coordinates below are in sculpt units, (right, towards viewer, up). No external art.
"""
import math
import sys
from functools import lru_cache
from math import cos, sin, pi, exp, sqrt
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Euler

args = sys.argv[sys.argv.index("--") + 1:]
out = Path(args[0]).resolve()
out.mkdir(exist_ok=True, parents=True)
proof = "--proof" in args
draft = "--draft" in args
fine = "--fine" in args
tau = math.tau
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
piece = None
objects = []
head = False
materials = {}
BASE = 0.52
pivot = Vector((0, 0, 6.65))
# Small, fixed tilt to keep the face legible from the office camera.
pose = Euler(tuple(math.radians(a) for a in (-6.5, -3.4, -3.0))).to_matrix()


@lru_cache(None)
def rgb(hexcode):
    values = [int(hexcode[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c < .04045 else ((c + .055) / 1.055) ** 2.4 for c in values)


def colour(value):
    return rgb(value) if isinstance(value, str) else value


def mix(first, second, amount):
    amount = min(1, max(0, amount))
    return tuple(x + (y-x)*amount for x, y in zip(colour(first), colour(second)))


def finish(label, rough, metal=0, spec=.34):
    mat = bpy.data.materials.new(label)
    mat.use_nodes = True
    mat.diffuse_color = (1, 1, 1, 1)
    shader = mat.node_tree.nodes['Principled BSDF']
    shader.inputs['Roughness'].default_value = rough
    shader.inputs['Metallic'].default_value = metal
    shader.inputs['Specular IOR Level'].default_value = spec
    c = mat.node_tree.nodes.new('ShaderNodeVertexColor')
    c.layer_name = 'Palette'
    c.location = (-520, 220)
    mat.node_tree.links.new(c.outputs['Color'], shader.inputs['Base Color'])
    materials[label] = mat


finish("Vinyl", .60)
finish("Tailoring", .78, spec=.23)
finish("Lacquer", .32, spec=.36)
finish("Brass", .36, metal=.60)
finish("Hair", .53, spec=.29)


def section(title, portrait=False):
    global piece, head
    head = portrait
    piece = bpy.data.collections.new(title)
    scene.collection.children.link(piece)


def point(p):
    v = Vector((p[0], -p[1], p[2]))
    return pivot + pose @ (v-pivot) if head else v


def mesh(name, vs, fs, paint, surface='Vinyl', smooth=True):
    data = bpy.data.meshes.new(name)
    data.from_pydata([point(a) for a in vs], [], fs)
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(data)
    bm.free()
    for poly in data.polygons:
        poly.use_smooth = smooth
    data.materials.append(materials[surface])
    palette = data.color_attributes.new(name='Palette', type='BYTE_COLOR', domain='POINT')
    data.color_attributes.active_color = palette
    for i, vertex in enumerate(vs):
        c = paint(*vertex) if callable(paint) else paint
        palette.data[i].color = (*colour(c), 1.0)
    obj = bpy.data.objects.new(name, data)
    piece.objects.link(obj)
    objects.append(obj)
    return obj


def rings(name, rows, paint, surface='Vinyl', caps=True, smooth=True):
    n = len(rows[0])
    vs = [pt for row in rows for pt in row]
    fs = []
    for offset in range(0, len(vs)-n, n):
        for i in range(n):
            a = offset+i
            b = offset+(i+1) % n
            fs.append((a, b, b+n, a+n))
    if caps:
        fs.extend([tuple(range(n-1, -1, -1)), tuple(range(len(vs)-n, len(vs)))])
    return mesh(name, vs, fs, paint, surface, smooth)


def spow(x, power=1):
    return math.copysign(abs(x)**power, x)


def count(n):
    return n + n//2 if fine else n


def cubic(points, steps):
    """Centrally differenced cubic sections with exact endpoints."""
    if steps == 1:
        return points
    extended = [points[0]] + list(points) + [points[-1]]
    samples = []
    for a, b, c, d in zip(extended, extended[1:], extended[2:], extended[3:]):
        for j in range(steps):
            t = j/steps
            k = (-t*(1-t)**2*.5, 1+t*t*(1.5*t-2.5), t*(.5+t*(2-1.5*t)), .5*t*t*(t-1))
            samples.append(tuple(sum(x*y for x, y in zip(q, k)) for q in zip(a, b, c, d)))
    return samples + [points[-1]]


def lathe(name, levels, paint, surface='Vinyl', sides=24, power=1.0, steps=1, yaw=0):
    n = count(sides)
    rows = []
    for z, x, d, rx, ry in cubic(levels, steps):
        row = []
        for j in range(n):
            a = tau*j/n
            u, v = spow(sin(a), power)*rx, spow(cos(a), power)*ry
            row.append((x+u*cos(yaw)+v*sin(yaw), d+v*cos(yaw)-u*sin(yaw), z))
        rows.append(row)
    return rings(name, rows, paint, surface)


def oval(name, p, radii, paint, surface='Vinyl', sides=14, stacks=9, tilt=0, turn=0):
    n, m = count(sides), count(stacks)
    rows = []
    for i in range(m):
        b = (pi-.065)*(i/(m-1)-.5)
        row = []
        for j in range(n):
            a = tau*j/n
            x, y = radii[0]*cos(b)*sin(a), radii[1]*cos(b)*cos(a)
            z = radii[2]*sin(b)
            x, z = x*cos(tilt)-z*sin(tilt), x*sin(tilt)+z*cos(tilt)
            row.append((p[0]+x*cos(turn)+y*sin(turn), p[1]+y*cos(turn)-x*sin(turn), p[2]+z))
        rows.append(row)
    return rings(name, rows, paint, surface)


def sweep(name, knots, paint, surface='Vinyl', steps=3, n=10, normal=(0, 1, 0), power=1):
    """Closed, tapered strokes, with a fixed reference normal or a surface normal."""
    samples = cubic(knots, count(steps))
    n = count(n)
    rows = []
    for i, s in enumerate(samples):
        here = Vector(s[:3])
        tangent = (Vector(samples[min(i+1, len(samples)-1)][:3])-Vector(samples[max(0, i-1)][:3])).normalized()
        seed = Vector(normal(*here) if callable(normal) else normal)
        if abs(tangent.dot(seed.normalized())) > .998:
            seed = Vector((1, 0, 0)) if abs(tangent.x) < .8 else Vector((0, 0, 1))
        across = tangent.cross(seed).normalized()
        up = across.cross(tangent).normalized()
        u = max(.0008, s[3])
        v = max(.0008, s[4] if len(s)>4 else u)
        rows.append([tuple(here + across*(spow(cos(tau*j/n), power)*u) +
                           up*(spow(sin(tau*j/n), power)*v)) for j in range(n)])
    return rings(name, rows, paint, surface)


def panel(name, points, field, paint, surface='Tailoring', thickness=.04, inset=.045):
    """Cut a garment or badge on a curved surface. Softly roll the edge."""
    cx = sum(p[0] for p in points)/len(points)
    cz = sum(p[1] for p in points)/len(points)
    rows = []
    for factor, depth in [(1-inset, -thickness), (1, -thickness*.65), (1, -.012), (1-inset, 0)]:
        row = []
        for p in points:
            x, z = cx+(p[0]-cx)*factor, cz+(p[1]-cz)*factor
            row.append((x, field(x,z)+depth+(p[2] if len(p)>2 else 0), z))
        rows.append(row)
    return rings(name, rows, paint, surface)


def star(name, x, d, z, size, normal=0):
    rows=[]
    for r, h in [(.9,-.016), (1,0), (.78,.018), (.035,.05)]:
        row=[]
        for i in range(10):
            a=i*tau/10
            k=r*size*(.48 if i%2 else 1)
            row.append((x+sin(a)*k*cos(normal)+h*sin(normal),d-sin(a)*k*sin(normal)+h*cos(normal),z+cos(a)*k))
        rows.append(row)
    return rings(name, rows, "EFC675", "Brass", smooth=False)


def profile(levels, height):
    a, b = 0, len(levels)-1
    if height<=levels[0][0]:
        return levels[0][1:]
    if height>=levels[-1][0]:
        return levels[-1][1:]
    while b-a>1:
        m=(a+b)//2
        if levels[m][0] <= height:
            a=m
        else:
            b=m
    t = (height-levels[a][0])/(levels[b][0]-levels[a][0])
    return tuple(x+(y-x)*t for x,y in zip(levels[a][1:], levels[b][1:]))


def gauss(x, y):
    return exp(-x*x-y*y)


skin, palm = "F4A16D", "F5AC7C"
gold, cream, silk = "E9B856", "FFF7E7", "F4F1E9"
coat, pants, shoe = "172C52", "182741", "192236"


# The portrait is a single rounded surface through the cheeks, brow, chin and
# nose. Extra angular samples on the front let the eyelids follow the silhouette.
face_profile = cubic([
    (5.44, .17, .62, .24), (5.51, .66, .58, .65),
    (5.66, 1.12, .39, 1.10), (5.92, 1.52, .16, 1.39),
    (6.27, 1.83, .07, 1.53), (6.74, 2.03, .03, 1.62),
    (7.22, 2.11, .00, 1.68), (7.68, 2.14, -.04, 1.73),
    (8.13, 2.13, -.055, 1.78), (8.52, 2.08, -.09, 1.71),
    (8.89, 1.91, -.14, 1.57), (9.20, 1.52, -.18, 1.26),
    (9.40, .97, -.20, .82), (9.49, .25, -.20, .28),
], 4)


def planes(x, h):
    u = abs(x)
    nose = .26*gauss(x/.26, (h-7.20)/.59) + .357*gauss(x/.367, (h-6.966)/.228)
    nose += .142*gauss((u-.31)/.147, (h-6.913)/.137)
    brow = .166*gauss((u-.75)/.78, (h-7.78-u*.12)/.21)
    brow -= .106*gauss((u-.83)/.60, (h-7.52-u*.05)/.18)
    cheeks = .14*gauss((u-1.13)/.65, (h-7.02)/.32)
    cheeks += .092*gauss((u-1.0)/.68, (h-6.43)/.36)
    mouth = .135*gauss(x/.75, (h-6.51)/.29)
    chin = .122*gauss(x/.80, (h-5.92)/.25)
    return nose+brow+cheeks+mouth+chin


def face(x,h):
    rx,d,ry = profile(face_profile,h)
    frac = max(0,1-abs(x/rx)**2.32)**(1/2.32)
    return d + ry*frac + planes(x,h)*frac**1.6


def skin_colour(x,d,z):
    a = abs(x)
    c = mix("D47B4D", skin, (z-5.45)*1.3)
    if d < 0:
        return c
    c = mix(c, "FFCC99", .47*gauss(x/1.55,(z-8.24)/.50))
    c = mix(c, "F78764", .8*gauss((a-1.27)/.56, (z-6.98)/.31))
    c = mix(c, "FFCF9E", .91*gauss((a-.95)/.62, (z-7.44)/.27))
    c = mix(c, "D17A4B", .38*gauss((a-.94)/.59, (z-7.75)/.20))
    c = mix(c, "EF885E", .63*gauss(x/.40, (z-6.90)/.21))
    c = mix(c, "CA6A44", .65*gauss(x/.47, (z-6.77)/.057))
    return mix(c,"FFD39D", .39*gauss(x/.77, (z-5.93)/.19))


def portrait():
    section("05  Face • sculpt", True)
    rows=[]
    # Densify around the nose, maintaining a regular closed surface at the rear.
    n=count(78)
    for h,rx,d,ry in face_profile:
        ring=[]
        for j in range(n):
            t = tau*(j/n-.5)
            a = t-.50*sin(t)
            x=rx*sin(a)
            depth=face(x,h) if abs(a)<pi/2 else d+ry*cos(a)
            ring.append((x,depth,h))
        rows.append(ring)
    rings("Portrait • cheeks, brow, nose and chin",rows,skin_colour)
    for side in [-1,1]:
        s=side
        oval("Ear", (2.061*s,-.043,7.015),(.315,.258,.485),"EE9468",sides=18,stacks=11,tilt=-s*.13)
        oval("Concha", (2.213*s,.151,7.054),(.119,.074,.267),"CF6F54",tilt=-s*.22,turn=s*.31)
        sweep("Helix",[(2.13*s,.18,7.19,.031),(2.23*s,.17,7.265,.051),
                        (2.279*s,.17,7.116,.042),(2.233*s,.202,6.94,.027),
                        (2.182*s,.2,6.85,.009)],"FFB483", n=8)
        oval("Earlobe",(2.114*s,.047,6.753),(.166,.173,.211),"F3A272")
        # Each arc is projected onto the sculpt rather than a flat facial plane.
        def arc(name, shape, color, height=.014, surface="Vinyl", n=8, steps=3):
            return sweep(name,[(s*x, face(s*x,z)+height, z, r, t[0] if t else r)
                                for x,z,r,*t in shape],color,surface,n=n,steps=steps)

        # Eyelids are deliberately asymmetric.
        ex=.881
        ez=7.482+.04*s
        rise=.093
        w=.454
        eyeH=.185+.016*s

        def outline(u):
            x=(ex+w*u)*s
            center=ez+rise*u*.56
            taper=max(0,1-u*u)
            return x, center-eyeH*.95*taper**.74, center+eyeH*.95*taper**.71

        def eye_depth(x,z):
            u=(abs(x)-ex)/w
            return face(x,ez+rise*u*.56)+.065+.078*max(0,1-u*u)

        # Convex almond of white enamel with the iris clipped by both lids.
        def insert(name, radius, color, lift):
            loops=[]
            w2=radius if radius else w
            for i in range(count(19)):
                v=sin((i/(count(19)-1)-.5)*(pi-.05))
                u=v*w2/w
                x,bottom,top=outline(u)
                if radius:
                    spread=radius*sqrt(1-v*v)
                    bottom=max(ez+.028-spread,bottom+.003)
                    top=min(ez+.028+spread,top-.003)
                mid=(top+bottom)*.5
                hh=(top-bottom)*.5
                d=eye_depth(x,mid)+lift
                loops.append([(x,d+depth+(.004*abs(v) if radius else 0),mid+hh*h) for h,depth in [
                    (-1,-.024),(-1,0),(-.7,.015),(0,.025),(.7,.015),(1,0),(1,-.024),(.3,-.06),(-.3,-.06)]])
            rings(name,loops,color,"Lacquer")
        insert("Sclera",0,"FFEFD8",0)
        insert("Iris • outer ring",.236,"283745",.028)
        insert("Iris • marine blue",.197,lambda x,y,z: mix("537F98","273846",(z-ez+.12)/.30),.048)
        insert("Pupil",.151,"171A23",.067)
        xx=ex*s-.061
        oval("Catchlight",(xx,eye_depth(xx,ez)+.093,ez+.061),(.048,.021,.049),"FFFEF7","Lacquer",sides=10,stacks=7)
        xx=ex*s+.098
        oval("Catchlight • lower",(xx,eye_depth(xx,ez)+.082,ez-.058),(.019,.014,.017),"C3DDE9","Lacquer",sides=8,stacks=5)
        for upper in [False,True]:
            pts=[]
            shading=[]
            for i in range(11):
                u=i/5-1
                x,b,t=outline(u)
                z=t if upper else b
                ht=1-u*u
                pts.append((x,eye_depth(x,z)+.025, z, (.013+(.039 if upper else .012)*ht), .034+ht*.046))
                shading.append((x,eye_depth(x,z)-.05, z+(.069 if upper else -.061),
                                .021+(.104 if upper else .084)*ht,.035+ht*.072))
            sweep("Upper lid" if upper else "Lower lid",shading,"F3B17F" if upper else "FFC99C",steps=2,n=8)
            sweep("Lid edge",pts,"492D26" if upper else "A0543C",steps=2,n=8)
        arc("Eye bag",[(.48,ez-.19,.008),(.72,ez-.293,.033),(.99,ez-.32,.033),(1.25,ez-.22,.014),(1.44,ez-.085,.003)],
            "DF9465",.014)
        arc("Eye bag • highlight",[(.55,ez-.17,.007),(.75,ez-.249,.046),(.99,ez-.24,.054),(1.27,ez-.155,.014)],
            "FFBE8F",.039)
        arc("Expression line",[(1.32,ez-.005,.004),(1.47,ez+.005,.019),(1.583,ez+.086,.004)],"CD7852",.011)
        arc("Expression line",[(1.33,ez-.065,.007),(1.46,ez-.11,.019),(1.56,ez-.096,.002)],"D57755",.012)
        brow=[(.285,ez+.248,.022,.023),(.45,ez+.273,.105,.105),
              (.77,ez+.362,.130,.108),(1.135,ez+.445,.123,.105),
              (1.412,ez+.416,.084,.095),(1.61,ez+.312,.013,.020)]
        arc("Brow shadow",[(x,h-.034,r*.93,d) for x,h,r,d in brow],"965838",.009)
        arc("Swept brow",brow,"E4B97A",.069,"Hair",12)
        arc("Brow • light",[(x,h+.026,r*.20,d*.295) for x,h,r,d in brow],"F7D396",.156,"Hair")
        arc("Frown",[(.151,7.752,.003),(.196,7.95,.022),(.331,8.089,.008)],"D58758")
        arc("Ala",[(.171,6.842,.003),(.297,6.852,.031),(.393,6.921,.043),(.358,7.031,.009)],
            "F29D70",.004)
        x=.263*s
        oval("Nostril",(x,face(x,6.839)+.013,6.839),(.078,.035,.034),"AB573D",tilt=s*.16,turn=s*.57,sides=12,stacks=7)
        arc("Smile fold",[(.415,6.91,.004),(.548,6.805,.02),(.762,6.53,.031),(.916,6.213,.013),(.969,6.15,.002)],
            "DA8357",.009)
        arc("Smile fold • return",[(.54,6.754,.005),(.683,6.536,.03),(.835,6.261,.006)],"FFB880",.016)
        arc("Jowl",[(.75,6.275,.003),(.823,6.107,.014),(.939,6.01,.001)],"DB8258",.011)
    for z,w in [(8.196,.83),(8.366,1.135)]:
        sweep("Forehead crease",[(x,face(x,h)+.002,h,.002+.014*(1-u*u))
            for u in [-1,-.75,-.5,-.25,0,.25,.5,.75,1]
            for x,h in [(u*w,z+.055*u*u+.014*sin(u*6))]],"D98A5A",steps=2,n=6)

    def lip(name,path,c,depth):
        sweep(name,[(x,face(x,z)+depth,z,r,b) for x,z,r,b in path],c,n=10,steps=3)
    lip("Cupid bow",[(-.747,6.301,.009,.013),(-.452,6.405,.052,.054),
        (-.168,6.454,.066,.086),(0,6.433,.056,.081),(.15,6.455,.062,.09),
        (.406,6.413,.046,.074),(.650,6.37,.012,.012)],"CD6D55",.025)
    lip("Lower lip",[(-.69,6.318,.012,.018),(-.40,6.321,.061,.08),(-.103,6.296,.089,.094),
        (.183,6.32,.089,.09),(.477,6.361,.052,.075),(.661,6.365,.009,.011)],"F49476",.034)
    lip("Lip line",[(-.765,6.287,.003,.009),(-.525,6.355,.024,.025),(-.20,6.381,.028,.021),
        (.044,6.376,.033,.033),(.324,6.392,.027,.035),(.544,6.389,.014,.019),(.716,6.335,.003,.009)],"7E392B",.103)
    lip("Chin groove",[(-.492,6.14,.004,.004),(-.255,6.116,.018,.012),(.097,6.114,.027,.02),(.39,6.165,.003,.004)],"D67B51",.012)


def coiffure():
    section("06  Hair • swept crest", True)
    # A single shell surrounds the nape, temples and crown. Its ridges turn
    # progressively into the part rather than running like lines of longitude.
    def cap(a,t):
        rim = 6.43 + 2.28/(1+exp(-8.2*(cos(a)-.37))) + .12*sin(2*a-.5)
        b = math.asin((rim-7.62)/2.02)
        h=b+(pi/2-.011-b)*t
        a += .53*t*t + .055*sin(t*pi*2)
        k = .035*cos(20*a-t*8)+.019*cos(37*a-t*14)
        r = (2.311+.13*sin(2*h)+k-.016*sin(a))*cos(h)
        x = r*sin(a)-.094*t*t
        d = r*.95*cos(a)-.135-.052*t*t
        z = 7.62+2.155*sin(h)+.066*sin(a*4)*cos(h)*sin(t*pi)
        return x,d,z

    def wheat(x,d,z):
        return mix("BC8043","F3CF8D", (z-6.2)*.281+.1*cos(x*4+d*8))
    # Hem turns in to meet the head.
    first = [cap(tau*j/count(72),0) for j in range(count(72))]
    rows = [[(x*.85,d*.85,h+.17) for x,d,h in first],
            [(x*.97,d*.97,h-.016) for x,d,h in first]]
    for k in range(count(14)):
        rows.append([cap(tau*j/count(72), k/(count(14)-1)) for j in range(count(72))])
    rings("Cap • tapered nape",rows,wheat,"Hair")
    for s in (-1,1):
        def radial(x,d,z):
            return (x,d+.1,z-7.62)
        for i in range(8):
            a=s*(1.19+i*.276)
            path=[]
            for j in range(8):
                t=j/7
                start=1-t
                angle=a+s*(.40*start**1.3-.185*t**2)
                x,d,z=cap(angle,t*.86)
                k=sin(t*pi)
                path.append((x,d,z,.008+(.185+.055*(i%3))*k,.01+.069*k))
            sweep("Crown fluting",path,"D9A85F" if i%2 else "E1B370","Hair",normal=radial,n=9,steps=2)
        for i in range(4):
            path=[
                (1.823*s,1.086-i*.24,8.874,.052,.08),
                ((2.01+.072*i)*s,.75-i*.254,8.663,.283,.212),
                ((2.088+.051*i)*s,.54-i*.206,8.106+i*.026,.231,.147),
                ((2.048+.075*i)*s,.48-i*.204,7.686+.043*i,.176,.089),
                ((2.04+.069*i)*s,.483-i*.221,7.264+.063*i,.106,.068),
                ((2.066+.061*i)*s,.49-i*.19,7.14+.09*i,.009,.013),
            ]
            sweep("Temple",path,["E3B778","F0CD8D","D2A460","C28B4F"][i],"Hair",normal=(s,0,0),steps=3,n=10)
    # The whole lock is swept across the forehead. Separate shallow flutes
    # keep the comb-over legible in silhouette and from a high camera.
    layers = [
      [(-2.13,.27,8.02,.05,.042),(-2.04,.78,8.518,.289,.304),
       (-1.793,1.032,8.972,.462,.425),(-1.11,1.412,9.161,.565,.468),
       (-.34,1.61,9.148,.57,.467),(.42,1.58,9.008,.485,.396),
       (1.137,1.409,8.952,.397,.326),(1.766,1.133,9.007,.329,.294),
       (2.061,.788,9.164,.218,.176),(2.145,.48,9.348,.014,.022)],
      [(-2.236,.082,8.364,.024,.028),(-2.044,.28,8.932,.334,.31),
       (-1.508,.613,9.364,.466,.52),(-.71,.89,9.581,.465,.586),
       (.124,.945,9.499,.411,.59),(.864,.895,9.337,.364,.546),
       (1.52,.832,9.237,.323,.431),(1.924,.555,9.269,.185,.298),
       (2.106,.153,9.407,.016,.022)],
      [(-1.947,-.62,8.685,.046,.055),(-1.747,-.419,9.132,.349,.387),
       (-1.197,-.186,9.483,.455,.53),(-.461,.078,9.681,.352,.601),
       (.38,.144,9.645,.329,.561),(1.151,.178,9.359,.354,.498),
       (1.77,.06,9.232,.2,.386),(1.915,-.236,9.206,.01,.014)],
    ]
    for idx,path in enumerate(layers):
        def gold_hair(x,d,h):
            c=mix("C28644","FCE09E",(h-8.44)/1.32)
            return mix(c,"E3B66D",.17+.10*cos(h*14+x*.6))
        sweep("Wave %d"%(idx+1),path,gold_hair,"Hair",n=20,steps=4)
        # Fine parallel, tapering streaks follow the actual frame of the lock.
        samples=cubic(path,4)
        for i,base in enumerate([-.77,-.47,-.13,.24,.58,.839]):
            strand=[]
            for j in range(2+i%3,len(samples)-1,2):
                u=j/(len(samples)-1)
                x,d,h,w,r=samples[j]
                a=(Vector(samples[j+1][:3])-Vector(samples[j-1][:3])).normalized()
                b=a.cross(Vector((0,1,0))).normalized()
                c=b.cross(a).normalized()
                v=base+.09*sin(u*tau+i*.62)
                p=Vector((x,d,h))+b*(w*v)+c*(r*sqrt(1-v*v)-.008)
                thickness=.005+.033*sin(pi*u)**.75
                strand.append((*p,thickness*1.88,thickness*.86))
            strand[0]=(*strand[0][:3],.002,.002)
            strand[-1]=(*strand[-1][:3],.002,.002)
            sweep("Silk strand",strand,["DBA657","EEC074","F8D689","FDE3A3","F9D589","FFEDB7"][i],"Hair",steps=1,n=7)
    # A short ribbon swept in the opposite direction at the part.
    sweep("Parting",[(2.091,.298,7.885,.024,.02),(2.023,.647,8.307,.214,.155),
        (1.718,1.051,8.597,.18,.26),(1.343,1.34,8.715,.179,.221),
        (.88,1.589,8.769,.042,.06)],"DEAE65","Hair",steps=4,n=14)


def pedestal():
    section("00  Collector's plinth")
    levels=[
        (.00,2.46),(.015,2.50),(.075,2.555),(.15,2.555),(.174,2.54),
        (.187,2.465),(.227,2.431),(.385,2.431),(.41,2.456),(.435,2.447),
        (.484,2.398),(.519,2.315),(.521,2.26),(.52,2.1)]
    lathe("Blue enamel",[(z,0,0,r,r) for z,r in levels],"142846","Lacquer",sides=68)
    for height,rad,w in [(.092,2.553,.043),(.211,2.447,.036),(.402,2.461,.023)]:
        lathe("Turned brass edge",[(height+w*k,0,0,rad+a,rad+a)
              for k,a in [(-.65,-.03),(-.50,.003),(-.27,.014),(.27,.014),(.5,.003),(.6,-.03)]],gold,"Brass",sides=64)
    lathe("Velvet inset",[(.502,0,0,2.18,2.18),(.517,0,0,2.19,2.19),(.521,0,0,2.16,2.16),
                            (.521,0,0,2,2)],"213A60","Tailoring",sides=64)
    for j in range(-2,3):
        angle = j*.151
        star("Inlaid star", 2.431*sin(angle), 2.431*cos(angle), .302, .088 if j else .111, angle)


def trousers():
    section("01  Oxfords and trousers")
    # Slightly splayed feet and independent curved welts.
    for s in (-1,1):
        k=.662*s
        a=.111*s
        def shoe_loft(name,levels,c,finish='Lacquer'):
            return lathe(name,[(h,k+s*.024*d,d,rx,ry) for h,d,rx,ry in levels],c,
                         finish,sides=22,power=.80,yaw=a)
        shoe_loft("Stacked sole",[
            (.520,.134,.519,.826),(.54,.134,.571,.899),(.571,.134,.585,.912),(.636,.134,.585,.912),
            (.668,.134,.567,.907),(.68,.134,.548,.876)],"0A1322")
        shoe_loft("Leather welt",[(.626,.134,.566,.898),(.647,.134,.587,.914),(.677,.134,.574,.903),
                                  (.69,.134,.56,.886)],"674638")
        shoe_loft("Oxford",[(.661,.135,.555,.89),(.701,.135,.573,.881),(.81,.143,.58,.873),
                  (.946,.141,.561,.828),(1.035,.069,.532,.734),(1.16,-.038,.509,.62),
                  (1.291,-.061,.502,.58),(1.33,-.062,.48,.563)],shoe)
        def shoe_point(x,d,h,r):
            return (k+x*cos(a)+d*sin(a), d*cos(a)-x*sin(a), h,r)
        sweep("Cap seam",[shoe_point(x,d,z,r) for x,d,z,r in [
            (-.49,.651,.841,.006),(-.393,.689,.97,.018),(-.204,.747,1.023,.02),
            (0,.76,1.04,.016),(.204,.747,1.023,.02),(.393,.689,.97,.018),(.49,.651,.841,.006)]],
              "364054","Lacquer",n=7,steps=2)
        for i in range(3):
            d=.645-i*.077
            h=1.086+.057*i
            sweep("Waxed lace",[shoe_point(x,d-.07*abs(x),h-.52*x*x,r) for x,r in [
                (-.245,.013),(-.17,.021),(0,.024),(.17,.021),(.245,.013)]],"0B1529",steps=2,n=6)
        lathe("Pressed trouser leg",[
            (1.122,k,-.014,.477,.508),(1.127,k,-.01,.534,.579),
            (1.166,k,-.012,.568,.616),(1.29,k+.017*s,-.03,.549,.608),
            (1.35,k,-.043,.545,.592),(1.399,k,-.028,.56,.607),
            (1.67,k-.022*s,-.021,.541,.574),(2.04,k-.054*s,-.023,.549,.615),
            (2.47,k-.083*s,-.021,.571,.654),(2.93,k-.122*s,-.048,.567,.632),
            (3.16,k-.122*s,-.048,.495,.498)],pants,"Tailoring",sides=20,power=.763,steps=2)
        sweep("Pressed crease",[(k,.591,1.31,.005),(k-.02*s,.555,1.62,.022),
                (k-.054*s,.593,2.02,.019),(k-.083*s,.628,2.5,.018),
                (k-.117*s,.583,2.89,.005)],"253755","Tailoring",steps=2,n=6)
    oval("Trousers • waist",(0,-.079,2.756),(1.219,.774,.60),pants,"Tailoring",sides=26)
    lathe("Belt",[(2.775,0,0,1.154,.705),(2.796,0,0,1.19,.746),
                   (2.962,0,0,1.19,.746),(2.994,0,0,1.166,.719)],"192132","Lacquer",sides=24,power=.79)


coat_rings=cubic([
    (2.42,1.51,.851,-.042), (2.445,1.603,.904,-.041), (2.52,1.626,.923,-.038),
    (2.93,1.597,.961,-.015), (3.49,1.575,1.005,.042), (3.987,1.568,1.004,.052),
    (4.51,1.596,.992,.044), (4.958,1.711,.934,-.008), (5.237,1.746,.891,-.042),
    (5.411,1.529,.779,-.041), (5.56,1.008,.678,-.02), (5.635,.681,.62,0),
],3)


def coat_front(x,z):
    rx,ry,d=profile(coat_rings,z)
    return d+ry*max(0,1-abs(x/rx)**2.48)**(1/2.48)


def cut(name, rows, c, surf='Tailoring', roll=.02):
    """Rows run from left to right on the curved front of the jacket."""
    sections=[]
    for h,left,right,lift in rows:
        mid = (left+right)*.5
        r = (right-left)*.5
        w = min(.33,.033/max(.01,r))
        contour = [(-1,-roll*2.8),(-1,-roll*.93),(-1+w,0),
                   (-.41,roll*.48),(0,roll*.63),(.41,roll*.48),
                   (1-w,0),(1,-roll*.93),(1,-roll*2.8),
                   (.5,-roll*4),(0,-roll*4),(-.5,-roll*4)]
        sections.append([(mid+t*r,coat_front(mid+t*r,h)+lift+offset, h) for t,offset in contour])
    return rings(name,sections,c,surf)


def jacket():
    section("02  Suit • midnight twill")
    def twill(x,d,h):
        return mix("142445","243F6D",.25+.33*(h-2.40)/3.2+.15*d)
    lathe("Single-breasted blazer",[(z,0,d,rx,ry) for z,rx,ry,d in coat_rings],
          twill,"Tailoring",sides=36,power=2/2.48)
    # A short, dark inverted vent makes the jacket part below its button.
    cut("Vent",[(2.376,-.31,.312,-.003),(2.445,-.29,.282,.021),
                (2.77,-.112,.121,.031),(3.246,-.013,.012,.041)],"0F1C33")
    for s in (-1,1):
        # Pocket flap is modelled with a return at the outside seam.
        pocket=[(.773,3.194),(1.416,3.236),(1.411,3.057),(1.356,3.014),(.803,2.99),(.77,3.013)]
        panel("Pocket flap", [(x*s,h) for x,h in pocket],
              lambda x,h:coat_front(x,h)+.071, "243E69",thickness=.084)
        sweep("Pocket seam",[(s*x,coat_front(s*x,h)+.068,h,r) for x,h,r in [
            (.773,3.203,.01),(1.08,3.225,.021),(1.42,3.246,.013)]],"0E203C","Tailoring",n=7)
        sweep("Coat hem",[(s*x,coat_front(s*x,h)+.008,h,r) for x,h,r in [
            (.348,2.491,.008),(.785,2.504,.017),(1.272,2.523,.017),(1.533,2.54,.006)]],
            "304672","Tailoring",steps=2,n=6)
    for z in [3.49,2.904]:
        x=.396
        y=coat_front(x,z)
        oval("Horn button",(x,y+.05,z),(.088,.037,.088),"10192D","Lacquer")
        oval("Button centre",(x,y+.079,z),(.046,.012,.046),"405476","Lacquer",sides=9,stacks=6)

    def back(x,z):
        rx,ry,d = profile(coat_rings,z)
        return d-ry*max(0,1-abs(x/rx)**2.48)**(1/2.48)
    seam=[(0,back(0,h)-.007,h,.014) for h in [2.48,2.64,3.0,3.51,4,4.50,5,5.27,5.37]]
    sweep("Centre back seam",seam,"13213F","Tailoring",steps=3,n=6)
    for s in (-1,1):
        sweep("Side vent",[(x*s,back(x,h)-.008,h,r) for x,h,r in [
            (.96,2.48,.012),(.94,2.737,.022),(.91,3.12,.018),(.89,3.43,.006)]],
             "111F39","Tailoring",steps=3,n=7)
    section("03  Shirt and notched lapels")
    oval("Neck",(0,-.033,5.633),(.717,.659,.704),skin,sides=22)
    lathe("Shirt collar",[(5.281,0,0,.759,.682),(5.35,0,0,.81,.734),
                            (5.611,0,0,.762,.698),(5.67,0,0,.697,.665)],silk,"Tailoring")
    cut("Shirt front",cubic([(3.37,-.06,.08,.054),(3.94,-.327,.36,.050),
              (4.37,-.485,.493,.057),(4.93,-.716,.733,.059),(5.257,-.827,.831,.059),
              (5.464,-.723,.739,.075),(5.558,-.57,.575,.072)],3),silk,roll=.018)
    for s in (-1,1):
        def rows(values):
            return [(h,min(x*s,u*s),max(x*s,u*s),dep) for h,x,u,dep in values]
        cut("Upper lapel",rows([
            (4.814,.681,.74,.052),(5.049,.582,1.307,.076),
            (5.091,.599,1.312,.074),(5.427,.706,1.003,.069),
            (5.548,.742,.853,.043)]),"284473",roll=.034)
        cut("Lower lapel",rows([
            (3.277,.033,.065,.042),(3.428,.094,.206,.069),
            (4.066,.325,.757,.089),(4.485,.453,1.11,.095),
            (4.756,.563,1.352,.111),(4.803,.577,1.334,.117),
            (4.94,.623,1.002,.138),(5.03,.654,.842,.139),(5.095,.668,.769,.134),
            (5.365,.746,.763,.092)]),"2F4D7C",roll=.024)
        cut("Collar point",rows([
            (4.753,.476,.486,.159),(4.823,.392,.514,.168),
            (5.159,.245,.70,.179),(5.358,.365,.784,.178),
            (5.533,.521,.709,.118),(5.603,.57,.59,.071)]),cream,roll=.027)
    cut("Long scarlet tie",[(2.213,.056,.082,.124),(2.425,-.237,.369,.139),
            (2.475,-.273,.384,.139),(2.785,-.247,.35,.166),
            (3.149,-.252,.305,.161),(3.71,-.254,.236,.156),
            (4.42,-.206,.178,.121),(4.935,-.157,.16,.119),
            (5.05,-.166,.169,.124)],lambda x,d,h: mix("BD102B","EF2128",.86-abs(x)*1.41),
            "Vinyl",roll=.039)
    cut("Four-in-hand",[(4.858,-.119,.121,.178),(4.911,-.166,.165,.205),
            (5.141,-.263,.27,.205),(5.19,-.245,.252,.174),
            (5.246,-.169,.182,.158)],"E7242F","Vinyl",roll=.043)
    sweep("Tie dimple",[(0,coat_front(0,h)+.149,h,w,.015)
           for h,w in [(4.654,.001),(4.778,.031),(4.922,.024)]],"A01120",steps=3,n=7)
    # Enamel lapel flag with thirteen alternating stripes, curved to the pin.
    def flag(u,v,h):
        x=.997+u+.02*v
        z=4.557+v-.16*u-.015*sin(13*u)
        return x,coat_front(x,z)+.17+h+.016*cos(15*u),z
    def enamel(name,left,right,lo,hi,c,lift):
        lines=[]
        for i in range(7):
            x=left+(right-left)*i/6
            lines.append([flag(x,z,h+lift) for z,h in [(lo,-.014),(lo,0),(hi,0),(hi,-.014)]])
        rings(name,lines,c,"Brass" if name=="Pin" else "Vinyl",smooth=False)
    enamel("Pin",-.226,.226,-.147,.147,gold,-.004)
    enamel("Enamel",-.208,.208,-.127,.127,cream,.006)
    for j in range(7):
        y=-.127+j*.254*2/13
        enamel("Stripe",-.209,.209,y,y+.254/13,"D5162C",.012)
    enamel("Canton",-.21,-.033,-.008,.127,"284581",.019)
    for i in range(3):
        for j in range(2):
            oval("Pin star",flag(-.182+i*.059,.028+j*.061,.022),(.012,.01,.012),cream,sides=6,stacks=5)


def hands():
    section("04  Sleeves and hands")
    # His left arm hangs with a slight bend at the elbow.
    sweep("Left sleeve",[(1.343,-.022,5.207,.227,.25),(1.567,-.012,5.036,.486,.557),
          (1.745,-.043,4.598,.461,.535),(1.893,-.042,3.962,.408,.466),
          (1.976,.029,3.697,.426,.481),(1.97,.064,3.612,.416,.438),
          (2.014,.172,3.112,.4,.446),(2.012,.184,3.038,.392,.44),
          (2.012,.186,3.001,.339,.354)],coat,"Tailoring",steps=3,n=18)
    lathe("Left cuff",[(2.851,2.019,.206,.318,.362),(2.875,2.023,.21,.358,.395),
            (3.094,2.019,.166,.365,.404)],cream,"Tailoring",sides=18)
    oval("Cuff stud",(2.331,.32,2.929),(.049,.065,.064),gold,"Brass")
    lathe("Left palm",[(2.308,2.073,.189,.134,.175),(2.377,2.088,.182,.263,.323),
        (2.525,2.078,.188,.312,.381),(2.698,2.047,.202,.318,.397),
        (2.86,2.013,.207,.273,.308),(2.941,2.01,.204,.231,.273)],palm,sides=18,power=.86,steps=2)
    for i in range(4):
        x=2.074+i*.036
        d=.44-.177*i
        h=2.207+.045*(i-1)**2
        sweep("Relaxed finger",[(x+.065,d,2.579,.106,.138),(x+.041,d,2.40,.115,.158),
            (x-.045,d,h+.056,.10,.121),(x-.119,d,h+.009,.076,.083),
            (x-.202,d,h+.032,.011,.021)],palm,normal=(0,1,0),steps=2,n=9)
    oval("Thumb",(1.893,.488,2.601),(.149,.159,.286),palm,tilt=-.322)
    # Swept sections keep the bent elbow and upturned wrist continuous.
    sweep("Right upper sleeve",[(-1.369,.005,5.237,.143,.218),
        (-1.595,-.011,5.06,.471,.556),(-1.832,.008,4.691,.478,.538),
        (-2.019,.098,4.003,.453,.491),(-2.039,.208,3.695,.447,.457),
        (-2.012,.254,3.516,.393,.391),(-2.014,.26,3.34,.145,.184)],
        coat,"Tailoring",steps=3,n=18)
    sweep("Right forearm",[(-2.016,.091,3.793,.35,.317),
         (-2.053,.307,3.721,.456,.462),(-2.087,.753,3.819,.421,.486),
         (-2.157,1.173,4.067,.433,.474),(-2.159,1.247,4.107,.431,.463),
         (-2.156,1.296,4.137,.368,.386)],coat,"Tailoring",steps=3,n=18,normal=(1,0,0))
    sweep("Right cuff",[(-2.15,1.171,4.047,.369,.399),
         (-2.155,1.373,4.199,.378,.404),(-2.148,1.44,4.252,.359,.378)],
        cream,"Tailoring",n=16,steps=2,normal=(1,0,0))
    oval("Cuff stud",(-2.515,1.337,4.136),(.057,.081,.076),gold,"Brass")
    # Four fingers wrap back toward the palm, leaving a clear thumbs-up silhouette.
    oval("Right palm",(-2.109,1.563,4.555),(.434,.346,.463),palm,sides=18,stacks=12)
    for i in range(4):
        u=4.291+.195*i
        x=-2.152+.024*i
        r=.121+i*.009
        sweep("Curl %d"%(i+1),[(x-.302,1.474,u-.082,r*.84),
            (x-.353,1.707,u-.015,r),(x-.248,1.881,u+.005,r),
            (x+.061,1.934,u+.043,r),(x+.298,1.837,u+.071,r*.906),
            (x+.361,1.706,u+.085,r*.596)],lambda x,d,h:mix("E68E61","FFB683",(d-1.45)*1.8),
            steps=3,n=10,normal=(0,0,1))
    sweep("Raised thumb",[(-1.967,1.444,4.399,.136),(-1.844,1.553,4.643,.246),
         (-1.849,1.526,4.895,.228),(-1.976,1.565,5.206,.193),
         (-2.009,1.628,5.437,.18),(-2.031,1.669,5.566,.137),
         (-2.049,1.687,5.607,.063)],palm,steps=3,n=14)
    oval("Thumbnail",(-2.054,1.80,5.42),(.097,.021,.126),"F9B58D",tilt=.125,turn=.028)
    for i in range(3):
        oval("Sleeve button",(-2.498-i*.022,.747+i*.171,3.811+i*.077),
             (.038,.063,.064),"0D1830","Lacquer",sides=9,stacks=6)
        oval("Sleeve button",(2.392-i*.009,.155-i*.032,3.187+.169*i),
             (.047,.062,.061),"0D1830","Lacquer",sides=9,stacks=6)


def sculpt():
    pedestal()
    trousers()
    jacket()
    hands()
    portrait()
    coiffure()
    bpy.context.view_layer.update()


def studio():
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 8 if draft else 46
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.seed = 7
    scene.world = bpy.data.worlds.new('Soft blue fill')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes['Background'].inputs['Color'].default_value = (.77,.86,1,1)
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value = .52
    scene.view_settings.view_transform = 'Khronos PBR Neutral'
    scene.render.resolution_percentage=100
    scene.render.image_settings.color_mode='RGBA'
    camera = bpy.data.cameras.new("Portrait")
    camera.type='ORTHO'
    cam = bpy.data.objects.new("Portrait",camera)
    scene.collection.objects.link(cam)
    scene.camera = cam
    for name,location,power,size,c in [
        ('Softbox',(-6,-9,15),1760,8,(1,.899,.797)),
        ('Fill',(9,-6,9),900,7,(.755,.84,1)),
        ('Rim',(2.7,4.9,13.2),2200,6,(1,.844,.608)),
        ('Cool edge',(-7,3,8.4),960,5,(.47,.69,1)),
    ]:
        lamp=bpy.data.lights.new(name,'AREA')
        lamp.energy=power
        lamp.color=c
        lamp.shape='DISK'
        lamp.size=size
        obj=bpy.data.objects.new(name,lamp)
        scene.collection.objects.link(obj)
        obj.location=location
        obj.rotation_euler=(Vector((0,0,5.6))-obj.location).to_track_quat('-Z','Y').to_euler()


def view(name, side, elevation, zoom, z, width, height, transparent=False, ext='png'):
    a,b=math.radians(side),math.radians(elevation)
    cam=scene.camera
    cam.location=Vector((sin(a)*cos(b),-cos(a)*cos(b),sin(b)))*30+Vector((0,0,z))
    cam.rotation_euler = (Vector((0,0,z))-cam.location).to_track_quat('-Z','Y').to_euler()
    cam.data.ortho_scale=zoom
    scene.render.resolution_x=width
    scene.render.resolution_y=height
    scene.render.film_transparent=transparent
    scene.render.image_settings.file_format=ext.upper()
    if ext=='webp':
        scene.render.image_settings.quality=94
    scene.render.filepath=str(out/(name+'.'+ext))
    bpy.ops.render.render(write_still=True)

def export_static(name, group, height, base):
    from mathutils import Matrix
    top=max(v.co.z for obj in group for v in obj.data.vertices)
    k=height/(top-base)
    transform=Matrix.Scale(k,4) @ Matrix.Translation((0,0,-base))
    # Export joined copies. The source file keeps individually editable meshes.
    bpy.ops.object.select_all(action='DESELECT')
    copies=[]
    for original in group:
        copy=original.copy()
        copy.data=original.data.copy()
        scene.collection.objects.link(copy)
        copy.data.transform(transform)
        copy.select_set(True)
        copies.append(copy)
    bpy.context.view_layer.objects.active=copies[0]
    bpy.ops.object.join()
    model=bpy.context.active_object
    model.name=name
    model.data.name=name
    bpy.ops.export_scene.gltf(filepath=str(out/(name+".glb")), export_format="GLB", use_selection=True,
        export_vertex_color="ACTIVE", export_animations=False, export_skins=False,
        export_morph=False, export_texcoords=False, export_lights=False, export_cameras=False)
    print(name, len(model.data.vertices), "vertices", [round(x,5) for x in model.dimensions])
    bpy.data.objects.remove(model,do_unlink=True)


def source_file():
    # Editable, independent pieces in a static portrait scene.
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = .48 / max(v.co.z for o in objects for v in o.data.vertices)
    for area in bpy.context.screen.areas:
        if area.type == 'VIEW_3D':
            space=area.spaces.active
            space.shading.color_type='VERTEX'
            space.shading.light='STUDIO'
            space.overlay.show_overlays=False
            space.region_3d.view_distance=14.8
            space.region_3d.view_location=(0,0,5)
            space.region_3d.view_rotation=Vector((3,18,-3)).to_track_quat('-Z','Y')
            space.region_3d.view_perspective='ORTHO'
    scene.camera.data.ortho_scale=11.83
    scene.camera.location=(-4.3,-24,8.82)
    scene.camera.rotation_euler=(Vector((0,0,5))-scene.camera.location).to_track_quat('-Z','Y').to_euler()
    scene.render.resolution_x=1200
    scene.render.resolution_y=1480
    scene.render.filepath="//portrait.png"
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(out/"trump-figure.blend"),compress=True)


def floor_plane():
    bpy.ops.mesh.primitive_plane_add(size=700,location=(0,0,-.008))
    obj=bpy.context.object
    material=bpy.data.materials.new("Powder blue studio")
    material.use_nodes=True
    p=material.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value=(*rgb('B8C9D5'),1)
    p.inputs['Roughness'].default_value=.87
    obj.data.materials.append(material)
    return obj


sculpt()
studio()
base_objects=[o for o in objects if o.users_collection[0].name.startswith("00")]
fig=[o for o in objects if o not in base_objects]
if not proof:
    export_static('trump-desk',objects,.48,0)
    export_static('trump-floor',fig,1.82,BASE)
    if '--source' in args:
        source_file()
    view('trump-desk',-12,11,11.1,5.0,256,256,True,'webp')
    for o in base_objects:
        o.hide_render=True
    view('trump-floor',12,7.5,10.48,5.23,256,256,True,'webp')
else:
    plinth=floor_plane()
    w,h=(660,825) if draft else (1440,1800)
    view('portrait',-14,10,11.69,5.04,w,h)
    view('front',1,6,11.69,5.04,w,h)
    view('detail',-8,8.5,5.92,7.62,w,w)
    view('reverse',151,15,11.69,5.04,w,h)
    plinth.location.z=BASE-.01
    for o in base_objects:
        o.hide_render=True
    view('floor',24,9,10.99,5.25,w,h)
